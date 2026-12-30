#!/usr/bin/env node

/**
 * Sync from the official MCP Registry.
 * https://registry.modelcontextprotocol.io
 */

const https = require('https');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');

function fetch(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'awesome-agent-skills-sync/1.0' } }, (res) => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        return fetch(res.headers.location).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        const error = new Error(`HTTP ${res.statusCode} for ${url}`);
        error.status = res.statusCode;
        error.retryAfter = res.headers?.['retry-after'];
        return reject(error);
      }
      let data = '';
      res.on('error', reject);
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.setTimeout(30000, () => { req.destroy(); reject(new Error('timeout')); });
  });
}

async function fetchPage(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      return JSON.parse(await fetch(url));
    } catch (err) {
      const transient = !err.status || err.status === 429 || err.status >= 500;
      if (!transient || attempt >= 3) throw err;
      const seconds = Number(err.retryAfter);
      const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(err.retryAfter) - Date.now();
      const delay = Math.max(1000 * attempt, wait || 0);
      if (delay > 30000) throw err;
      console.warn(`  ${err.message}. Retrying in ${delay}ms`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

async function main() {
  console.log('Syncing MCP Registry...\n');

  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  // Try the official registry API
  // The registry uses a REST API - try common endpoints
  // Official API is v0.1 — paginated, 100 per page
  const BASE_URL = 'https://registry.modelcontextprotocol.io/v0.1/servers';
  const allServers = [];
  const seen = new Set();
  let cursor = null;
  let page = 0;

  while (true) {
    const url = cursor ? `${BASE_URL}?limit=100&cursor=${encodeURIComponent(cursor)}` : `${BASE_URL}?limit=100`;
    const data = await fetchPage(url);
    const servers = data?.servers ?? data?.items ?? data;
    if (!Array.isArray(servers)) throw new Error(`Invalid registry page ${page + 1}`);

    allServers.push(...servers);
    page++;
    console.log(`  Page ${page}: ${servers.length} servers (total: ${allServers.length})`);

    // Cursor is in metadata.nextCursor
    cursor = data.metadata?.nextCursor ?? data.cursor ?? data.next_cursor ?? data.nextCursor;
    if (cursor == null || cursor === '') break;
    if (typeof cursor !== 'string' || seen.has(cursor)) {
      throw new Error(`Invalid or repeated cursor on page ${page}`);
    }
    seen.add(cursor);
  }

  if (!allServers.length) throw new Error('Registry returned no servers');

  const normalized = allServers.map(item => {
    const s = item.server || item;
    const repoUrl = (s.repository && s.repository.url) || s.url || s.homepage || '';
    const ghMatch = repoUrl.match(/github\.com\/([^/]+)\/([^/]+)/);

    return {
      id: s.name || (ghMatch ? `${ghMatch[1]}/${ghMatch[2]}` : repoUrl),
      name: s.name || '',
      description: s.description || '',
      url: s.websiteUrl || repoUrl,
      repoUrl,
      category: 'mcp-server',
      platforms: ['claude-code', 'codex-cli', 'cursor', 'windsurf', 'gemini-cli'],
      source: 'mcp-registry-api',
      githubOwner: ghMatch ? ghMatch[1] : null,
      githubRepo: ghMatch ? ghMatch[2].replace(/[#?].*/, '') : null,
      version: s.version || null,
      stars: null,
      lastUpdated: new Date().toISOString(),
    };
  });

  console.log(`  ${normalized.length} servers from MCP registry API`);
  fs.writeFileSync(path.join(DATA_DIR, 'mcp-registry.json'), JSON.stringify(normalized, null, 2));

  // Summary
  const summary = {
    lastSync: new Date().toISOString(),
    source: 'mcp-registry',
    totalEntries: normalized.length,
  };
  fs.writeFileSync(path.join(DATA_DIR, 'mcp-registry-summary.json'), JSON.stringify(summary, null, 2));
}

main().catch(err => {
  console.error('MCP registry sync failed:', err);
  process.exit(1);
});
