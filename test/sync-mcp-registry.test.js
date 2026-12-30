const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const first = { servers: [{ server: { name: 'alpha' } }], metadata: { nextCursor: 'page2' } };
const last = { servers: [{ server: { name: 'beta' } }] };

function sync(t, pages) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.mkdirSync(path.join(dir, 'data'));
  fs.copyFileSync(path.join(__dirname, '../scripts/sync-mcp-registry.js'), path.join(dir, 'scripts/sync.js'));
  const catalog = path.join(dir, 'data/mcp-registry.json');
  const summary = path.join(dir, 'data/mcp-registry-summary.json');
  const previous = '[{"name":"old1"},{"name":"old2"}]';
  const previousSummary = '{"totalEntries":2,"lastSync":"old"}';
  fs.writeFileSync(catalog, previous);
  fs.writeFileSync(summary, previousSummary);

  const run = spawnSync(process.execPath, ['-e', `
    const { Readable } = require('node:stream');
    const pages = ${JSON.stringify(pages)};
    require('node:https').get = (url, options, callback) => {
      const page = pages.shift();
      if (page === undefined) process.exit(2);
      const res = Readable.from([JSON.stringify(page)]);
      res.statusCode = typeof page === 'number' ? page : 200;
      callback(res);
      return { on() {}, setTimeout() {} };
    };
    global.setTimeout = fn => queueMicrotask(fn);
    require('./scripts/sync.js');
  `], { cwd: dir, encoding: 'utf8', timeout: 5000 });
  assert.ifError(run.error);
  if (run.status !== 0) {
    assert.equal(fs.readFileSync(catalog, 'utf8'), previous);
    assert.equal(fs.readFileSync(summary, 'utf8'), previousSummary);
  }
  return { status: run.status, rows: JSON.parse(fs.readFileSync(catalog)), summary: JSON.parse(fs.readFileSync(summary)) };
}

test('later page failure keeps both files', t => {
  assert.equal(sync(t, [first, 503, 503, 503]).status, 1);
});

test('retry recovers without duplicating the first page', t => {
  const result = sync(t, [first, 503, last]);
  assert.equal(result.status, 0);
  assert.deepEqual(result.rows.map(row => row.name), ['alpha', 'beta']);
  assert.equal(result.summary.totalEntries, 2);
});

test('first page failure leaves the previous snapshot intact', t => {
  assert.equal(sync(t, [404]).status, 1);
});

test('invalid page cannot end pagination successfully', t => {
  assert.equal(sync(t, [first, {}]).status, 1);
});

test('repeated cursor fails instead of looping', t => {
  assert.equal(sync(t, [first, first]).status, 1);
});

test('empty registry cannot clear a previous snapshot', t => {
  assert.equal(sync(t, [{ servers: [] }]).status, 1);
});

test('empty page with a continuation cursor still fetches the next page', t => {
  const result = sync(t, [{ servers: [], metadata: { nextCursor: 'page2' } }, last]);
  assert.equal(result.status, 0);
  assert.deepEqual(result.rows.map(row => row.name), ['beta']);
});
