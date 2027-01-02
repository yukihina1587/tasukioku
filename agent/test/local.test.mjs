import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig, readToken } from '../src/config.mjs';
import { closeLocal, localRequest, serverFetch } from '../src/server.mjs';
import { runSetup } from '../src/setup.mjs';
import { runSwitch } from '../src/switch.mjs';
import { runSnapshot } from '../src/snapshot.mjs';
import { DatabaseSync } from 'node:sqlite';
import { runOpenStats } from '../src/stats.mjs';
import { startViewer } from '../src/ui-server.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-local-'));
const home = path.join(root, 'home');
const folder = path.join(root, 'Demo');
fs.mkdirSync(folder, { recursive: true });
after(() => {
  closeLocal();
  fs.rmSync(root, { recursive: true, force: true });
});

const bridge = fileURLToPath(new URL('../src/mcp-bridge.mjs', import.meta.url));

// Each tool call runs in its own process, as with the real tools.
function tool(name, args) {
  const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
  const run = spawnSync(process.execPath, [bridge, '--home', home], { input: `${JSON.stringify(message)}\n`, encoding: 'utf8', timeout: 30000 });
  return JSON.parse(run.stdout.trim()).result.structuredContent;
}

async function api(pathname, token = 'mcp-token') {
  const cfg = loadConfig(home);
  return serverFetch(cfg)(cfg.endpoint + pathname, { headers: { authorization: `Bearer ${readToken(cfg, token)}` } });
}

test('pressing Enter keeps everything on this PC, with no account or server', async () => {
  const answers = ['', 'pc-local', folder];
  const result = await runSetup({ home, register: () => {}, ask: async () => answers.shift() ?? '', log: () => {} });
  assert.equal(result.ok, true);
  assert.equal(result.autoSync, true);
  assert.equal(loadConfig(home).local, true);
});

test('a memory saved by one process is found by another and shown in the viewer', async () => {
  tool('save', { title: 'dates are ISO strings', body: 'decided for the demo', project: 'local:demo' });
  assert.equal(tool('search', { query: 'ISO strings', project: 'local:demo' }).items.length, 1);
  assert.equal((await api('/ui/api/records', 'sync-token')).status, 401);

  const cfg = loadConfig(home);
  const { server, url } = await startViewer(cfg);
  try {
    assert.equal((await fetch(url)).status, 200);
    const headers = { authorization: `Bearer ${readToken(cfg, 'mcp-token')}` };
    assert.equal((await (await fetch(`${url}/api/records`, { headers })).json()).items.length, 1);
    assert.equal((await fetch(url.replace('/ui', '/v1/export'), { headers })).status, 404);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test('the stats command shows what agents opened', async () => {
  const [{ ref }] = tool('search', { query: 'ISO strings', project: 'local:demo' }).items;
  tool('get', { refs: [ref] });
  const lines = [];
  await runOpenStats(() => loadConfig(home), { log: line => lines.push(line) });
  assert.equal(lines.length, 2, lines.join('\n'));
  assert.match(lines[0], /1件、のべ 1回/);
  assert.ok(lines[1].includes(`1回  ${ref} dates are ISO strings`));
});

test('records are copied to another store once, and deletions follow', async () => {
  // A second home stands in for the other server; both run the same code.
  const other = { ...loadConfig(home), dir: path.join(root, 'other') };
  fs.mkdirSync(other.dir, { recursive: true });
  for (const name of ['sync-token', 'mcp-token']) fs.copyFileSync(path.join(loadConfig(home).dir, name), path.join(other.dir, name));
  const send = async (cfg, pathname, body) => (await serverFetch(cfg)(cfg.endpoint + pathname, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${readToken(cfg, 'sync-token')}` },
    body: body && JSON.stringify(body),
  })).json();
  const copy = async () => send(other, '/v1/import', { records: (await send(loadConfig(home), '/v1/export?after=0')).records });
  const count = async () => (await send(other, '/v1/export?after=0')).records.filter(r => !r.deleted).length;
  await copy();
  await copy();
  assert.equal(await count(), 1);
  const { items } = await (await api('/ui/api/records')).json();
  const cfg = loadConfig(home);
  await serverFetch(cfg)(`${cfg.endpoint}/ui/api/delete`, { method: 'POST', headers: { authorization: `Bearer ${readToken(cfg, 'mcp-token')}` }, body: JSON.stringify({ ref: items[0].ref }) });
  await copy();
  assert.equal(await count(), 0);
});

test('switching asks first and does nothing for the current place', async () => {
  assert.deepEqual(await runSwitch('local', { home, ask: async () => 'y', log: () => {} }), { switched: false });
  await assert.rejects(runSwitch('http://example.com', { home, ask: async () => 'y' }), /usage/);
});

test('a snapshot is a readable copy and changes nothing else', async () => {
  tool('save', { title: 'snapshot me', body: 'x', project: 'local:demo' });
  const { file, total } = await runSnapshot(undefined, { home, log: () => {} });
  assert.equal(total, 1);
  const db = new DatabaseSync(file, { readOnly: true });
  assert.equal(db.prepare('SELECT title FROM records WHERE deleted = 0').get().title, 'snapshot me');
  db.close();
  await runSnapshot(undefined, { home, log: () => {} });
  await assert.rejects(runSnapshot(file, { home, log: () => {} }), /既にあります/);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(n => n.includes('.tmp')), []);
  assert.equal(loadConfig(home).local, true);
});

// Stands in for the Worker: the same code over HTTP, with its own database.
async function remote(dir, failImport) {
  const cfg = { ...loadConfig(home), dir };
  let imports = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.url === '/v1/import' && ++imports === failImport) return res.writeHead(500).end('{}');
    const body = req.method === 'POST' ? Buffer.concat(chunks) : undefined;
    const response = await localRequest(cfg, new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers, body }));
    res.writeHead(response.status).end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test('a switch whose second copy fails is finished by running it again', async () => {
  const dir = path.join(root, 'remote');
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['sync-token', 'mcp-token']) fs.copyFileSync(path.join(loadConfig(home).dir, name), path.join(dir, name));
  const { server, url } = await remote(dir, 2);
  const run = () => runSwitch(url, { home, ask: async () => 'y', log: () => {} });
  const marker = path.join(loadConfig(home).dir, 'switch-pending.json');
  try {
    await assert.rejects(run(), /サーバーがエラー/);
    assert.equal(loadConfig(home).endpoint, url);
    assert.ok(fs.existsSync(marker));
    assert.equal((await run()).switched, true);
    assert.ok(!fs.existsSync(marker));
    assert.equal((await (await api('/ui/api/records')).json()).items.length, 1);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test('a page with many projects is imported', async () => {
  const { importRecords } = await import('../../worker/src/transfer.mjs');
  const { openLocalDb } = await import('../src/local-db.mjs');
  const db = openLocalDb(path.join(root, 'many'));
  const records = Array.from({ length: 20 }, (_, i) => ({ ext_id: `m${i}`, kind: 'note', project: `local:p${i}`, title: 't', body: 'b', occurred_at: i }));
  assert.equal((await importRecords(db, { records })).received, 20);
  assert.equal((await db.prepare('SELECT COUNT(DISTINCT project_id) AS n FROM records').first()).n, 20);
  db.close();
});
