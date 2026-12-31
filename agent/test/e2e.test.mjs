// Two "PCs" share one local Worker. Needs `npm install` in ../../worker.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { runSetup } from '../src/setup.mjs';
import { collect } from '../src/sync.mjs';
import { openClaudeMem } from '../src/sources/claude-mem.mjs';
import { loadConfig } from '../src/config.mjs';
import { preview, runSync } from '../src/sync.mjs';
import { mask } from '../src/mask.mjs';

const workerDir = fileURLToPath(new URL('../../worker', import.meta.url));
const { unstable_dev } = createRequire(path.join(workerDir, 'package.json'))('wrangler');
const hook = fileURLToPath(new URL('../../recorder/src/hook.mjs', import.meta.url));
const persistTo = fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-e2e-'));
let worker;

before(async () => {
  const wrangler = path.join(workerDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const migrate = spawnSync(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', persistTo],
    { cwd: workerDir, encoding: 'utf8', env: { ...process.env, CI: '1' } });
  assert.equal(migrate.status, 0, migrate.stderr);
  worker = await unstable_dev(path.join(workerDir, 'src', 'index.mjs'), {
    config: path.join(workerDir, 'wrangler.toml'), local: true, persistTo, logLevel: 'error',
    vars: { SYNC_TOKEN: 'sync-t', MCP_TOKEN: 'mcp-t' }, experimental: { disableExperimentalWarning: true },
  });
});
after(async () => { await worker?.stop(); });

const claudeMemDb = cfg => path.join(path.dirname(cfg.dir), '.claude-mem', 'claude-mem.db');
const importAll = (cfg, options = {}) => runSync(cfg, { log: () => {}, open: openClaudeMem(claudeMemDb(cfg)), ...options });

function pc(device, rows = 0, settings) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-pc-'));
  for (const dir of ['.claude', '.claude-mem', '.tasukioku']) fs.mkdirSync(path.join(home, dir));
  const db = new DatabaseSync(path.join(home, '.claude-mem', 'claude-mem.db'));
  db.exec('CREATE TABLE observations (id INTEGER PRIMARY KEY, project TEXT, type TEXT, title TEXT, narrative TEXT, created_at TEXT)');
  db.exec('CREATE TABLE session_summaries (id INTEGER PRIMARY KEY, project TEXT, request TEXT, completed TEXT, next_steps TEXT, created_at TEXT)');
  for (let i = 0; i < rows; i++) db.prepare('INSERT INTO observations (project, type, title, narrative, created_at) VALUES (?,?,?,?,?)').run('Demo', 'discovery', `観察${i}`, 'あ'.repeat(3000), '2026-12-31T00:00:00Z');
  if (rows) db.prepare('INSERT INTO session_summaries (project, request, completed, next_steps, created_at) VALUES (?,?,?,?,?)').run('Demo', 'password=hunter2 で接続', '送信を実装', 'READMEを書く', '2026-12-31T01:00:00Z');
  db.close();
  fs.writeFileSync(path.join(home, '.tasukioku', 'sync-token'), 'sync-t');
  fs.writeFileSync(path.join(home, '.tasukioku', 'mcp-token'), 'mcp-t');
  fs.writeFileSync(path.join(home, '.tasukioku', 'config.json'), JSON.stringify({ endpoint: `http://127.0.0.1:${worker.port}`, device, projects: { Demo: 'local:demo' } }));
  if (settings !== undefined) fs.writeFileSync(path.join(home, '.claude', 'settings.json'), settings);
  return home;
}

// spawnSync would block the event loop that serves the local worker.
const runHook = (home, cwd) => new Promise(resolve => {
  const child = spawn(process.execPath, [hook, 'claude-code', 'SessionStart', '--home', home]);
  let out = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.on('close', () => resolve(out ? JSON.parse(out).hookSpecificOutput.additionalContext : ''));
  child.stdin.end(JSON.stringify({ cwd }));
});

test('work from one PC is handed to another; secrets are masked; resync sends nothing', async () => {
  const cfg = loadConfig(pc('pc-a', 45));
  const first = await importAll(cfg);
  assert.equal(first.accepted, 46);
  assert.equal(first.rejected, 0);
  assert.equal((await importAll(cfg)).accepted, 0);
  const context = await runHook(pc('pc-b'), path.join('C:', 'work', 'Demo', 'sub'));
  assert.ok(context.includes('Next: READMEを書く'));
  assert.ok(context.includes('pc-a'));
  assert.ok(!context.includes('hunter2'));
});

test('a server error keeps the cursor so the records are sent again', async () => {
  const cfg = loadConfig(pc('pc-c', 1));
  await assert.rejects(importAll(cfg, { fetchImpl: async () => ({ ok: false, status: 500 }) }));
  assert.equal((await importAll(cfg)).accepted, 2);
});

test('two PCs with the same device name keep separate records', async () => {
  for (let i = 0; i < 2; i++) assert.equal((await importAll(loadConfig(pc('twin', 1)))).accepted, 2);
});

test('a recreated database is sent again from the start', async () => {
  const cfg = loadConfig(pc('pc-e', 2));
  await importAll(cfg);
  const db = new DatabaseSync(claudeMemDb(cfg));
  db.exec("DELETE FROM observations; INSERT INTO observations (id, project, type, title, created_at) VALUES (1, 'Demo', 'x', 'new', '2026-12-30T12:00:00Z')");
  db.close();
  const again = await importAll(cfg);
  assert.equal(again.accepted, 1);
});

test('masking and deny terms', () => {
  for (const text of ['DB_PASSWORD=hunter2', '{"password": "hunter2"}', 'AWS_SECRET_ACCESS_KEY: hunter2', 'SYNC_TOKEN=hunter2']) {
    assert.ok(!mask(text).includes('hunter2'), text);
  }
  assert.ok(!mask('Acme Corp', ['acme']).includes('Acme'));
  const cfg = loadConfig(pc('pc-f', 1));
  assert.equal(preview({ ...cfg, denyTerms: ['password=HUNTER2'] }, { log: () => {}, open: openClaudeMem(claudeMemDb(cfg)) }).sendable, 1);
});

test('a failed first setup input can be corrected and nothing is stored before', async () => {
  const home = pc('pc-g', 1);
  const folder = path.join(home, 'Demo');
  fs.mkdirSync(folder);
  fs.rmSync(path.join(home, '.tasukioku', 'config.json'));
  const answers = ['http://wrong', 'https://example.workers.dev', 'pc-g', 'Demo', folder];
  await runSetup({ register: () => {}, home, ask: async () => answers.shift() ?? '', log: () => {}, check: () => [] });
  assert.deepEqual(loadConfig(home).projects, { Demo: 'local:demo' });
});

test('an unconfigured folder loads nothing', async () => {
  assert.equal(await runHook(pc('pc-h'), path.join('C:', 'work', 'Other')), '');
});

test('setup installs hooks only when approved, once, and keeps other settings', async () => {
  const home = pc('pc-d', 1, JSON.stringify({ theme: 'auto' }));
  fs.mkdirSync(path.join(home, '.codex'));
  const settings = path.join(home, '.claude', 'settings.json');
  const run = answer => runSetup({ register: () => {}, home, ask: async () => answer, log: () => {}, check: () => [], sync: async () => {} });
  assert.equal((await run('')).autoSync, false);
  assert.equal(fs.readFileSync(settings, 'utf8'), JSON.stringify({ theme: 'auto' }));
  await run('y');
  await run('y');
  const parsed = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.equal(parsed.theme, 'auto');
  assert.equal(parsed.hooks.Stop.length, 1);
  assert.equal(parsed.hooks.SessionStart.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.codex', 'hooks.json'), 'utf8')).hooks.Stop.length, 1);
});

test('the bridge lets a tool save and find a memory without holding the token', async () => {
  const home = pc('pc-m', 1);
  const bridge = fileURLToPath(new URL('../src/mcp-bridge.mjs', import.meta.url));
  const child = spawn(process.execPath, [bridge, '--home', home]);
  const replies = [];
  let buffer = '';
  child.stdout.on('data', chunk => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    replies.push(...lines.map(l => JSON.parse(l)));
  });
  const call = async (id, name, args) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    for (let i = 0; i < 100 && !replies.some(r => r.id === id); i++) await new Promise(r => setTimeout(r, 100));
    return replies.find(r => r.id === id).result.structuredContent;
  };
  assert.match((await call(1, 'save', { title: 'bridge decision', body: 'use stdio', project: 'local:brand-new' })).ref, /^n\d+$/);
  assert.equal((await call(2, 'search', { query: 'bridge decision' })).items[0].title, 'bridge decision');
  child.kill();
});

test('records claude-mem marked sensitive are not imported', async () => {
  const cfg = loadConfig(pc('pc-s', 1));
  const db = new DatabaseSync(claudeMemDb(cfg));
  db.prepare("INSERT INTO observations (project, type, title, created_at) VALUES ('Demo', 'sensitive', 'secret', '2026-12-30T00:00:00Z')").run();
  db.close();
  assert.equal(preview(cfg, { log: () => {}, open: openClaudeMem(claudeMemDb(cfg)) }).sendable, 2);
});

test('secrets and denied words inside claude-mem facts are masked and dropped', () => {
  const cfg = loadConfig(pc('pc-x', 0));
  const db = new DatabaseSync(claudeMemDb(cfg));
  db.exec('ALTER TABLE observations ADD COLUMN facts TEXT');
  const add = db.prepare("INSERT INTO observations (project, type, title, facts, created_at) VALUES ('Demo', 'discovery', ?, ?, '2026-12-30T00:00:00Z')");
  add.run('one', JSON.stringify(['config has "password": "hunter2"', 'DB_PASSWORD="hunter3"']));
  add.run('two', JSON.stringify(['folder D:\\Secret\\Client']));
  db.close();
  const items = collect({ ...cfg, denyTerms: ['D:\\Secret'] }, openClaudeMem(claudeMemDb(cfg)))[0].entries;
  assert.equal(items[1].reason, 'deny-term');
  assert.ok(!/hunter[23]/.test(items[0].item.body), items[0].item.body);
});

test('distilling is on by default only for someone at a terminal, and Muse alone stays off', async () => {
  const fresh = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-d-')), 'h');
  const work = path.join(path.dirname(fresh), 'Demo');
  fs.mkdirSync(path.join(fresh, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(fresh, '.tasukioku'), { recursive: true });
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(fresh, '.tasukioku', 'config.json'), JSON.stringify({ endpoint: 'https://example.workers.dev', device: 'd', projects: {}, folders: {} }));
  const read = () => JSON.parse(fs.readFileSync(path.join(fresh, '.tasukioku', 'config.json'), 'utf8'));
  const run = (interactive, find) => runSetup({ home: fresh, interactive, find, register: () => {}, check: () => [], sync: async () => {}, log: () => {},
    ask: async q => (/追加しますか/.test(q) ? 'y' : '') });
  const claude = { claude: () => '/bin/claude', muse: () => null };
  await run(false, claude);
  assert.notEqual(read().distill, true);
  await run(true, claude);
  assert.equal(read().distill, true);
  assert.equal(read().autoSync, false);
  // Running setup again keeps the earlier answer, whether it was yes or no.
  await run(false, claude);
  assert.equal(read().distill, true);
  await runSetup({ home: fresh, interactive: true, find: claude, register: () => {}, check: () => [], sync: async () => {}, log: () => {},
    ask: async q => (/追加しますか/.test(q) ? 'y' : /haiku/.test(q) ? 'n' : '') });
  await run(true, claude);
  assert.equal(read().distill, false);
  await run(true, { claude: () => null, muse: () => '/bin/muse' });
  assert.equal(read().distill, false);
  fs.rmSync(path.dirname(fresh), { recursive: true, force: true });
});

test('a tool distills its own turns only after an explicit yes', async () => {
  const fresh = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-o-')), 'h');
  fs.mkdirSync(path.join(fresh, '.tasukioku'), { recursive: true });
  const file = path.join(fresh, '.tasukioku', 'config.json');
  fs.writeFileSync(file, JSON.stringify({ endpoint: 'https://example.workers.dev', device: 'd', projects: {}, folders: {} }));
  const { chooseDistill } = await import('../src/distill-setup.mjs');
  const find = { claude: () => '/bin/claude', codex: () => '/bin/codex', agy: () => '/bin/agy' };
  const run = answers => chooseDistill({ home: fresh, tools: ['codex', 'agy'], interactive: true, log: () => {}, find,
    ask: async q => answers.find(([re]) => re.test(q))?.[1] ?? '' });
  const byDefault = await run([]);
  assert.equal(byDefault.distill, true);
  assert.deepEqual(byDefault.distillBy, {});
  const chosen = await run([[/Codex.*自身/, 'y'], [/agy.*会話を整理|Antigravity.*会話を整理/, 'n']]);
  assert.equal(chosen.distillBy.codex, 'codex');
  assert.equal(chosen.distillBy.agy, 'off');
  const only = await chooseDistill({ home: fresh, tools: ['codex'], interactive: true, log: () => {}, find: { ...find, claude: () => null },
    ask: async q => (/自身/.test(q) ? 'y' : '') });
  assert.equal(only.distillWith, 'none');

  const saved = extra => fs.writeFileSync(file, JSON.stringify({ endpoint: 'https://example.workers.dev', device: 'd', projects: {}, folders: {}, ...extra }));
  const ask = (answers, options = {}) => chooseDistill({ home: fresh, tools: ['codex'], interactive: true, log: () => {}, find: { ...find, muse: () => '/bin/muse' },
    ask: async q => answers.find(([re]) => re.test(q))?.[1] ?? '', ...options });
  const none = { ...find, claude: () => null, muse: () => null };
  // A no to muse turns it off.
  saved({ distill: true, distillWith: 'muse' });
  assert.equal((await ask([[/muse/, 'n']], { tools: ['muse'], find: { ...none, muse: () => '/bin/muse' } })).distill, false);
  // Something turned off stays off, even if an old per-tool entry is left.
  saved({ distill: false, distillBy: { codex: 'codex' } });
  assert.notEqual((await ask([], { find: none })).distill, true);
  // Enter does not turn codex-only into sending everything to claude.
  saved({ distill: true, distillWith: 'none', distillBy: { codex: 'codex' }, codexModel: 'small' });
  const kept = await ask([]);
  assert.equal(kept.distillWith, 'none');
  assert.equal(kept.codexModel, 'small');
  // Without a terminal, a choice whose program is missing is not lost.
  saved({ distill: true, distillWith: 'claude' });
  assert.notEqual((await ask([], { interactive: false, find: { ...none, codex: find.codex } })).distill, false);
  fs.rmSync(path.dirname(fresh), { recursive: true, force: true });
});
