import test from 'node:test';
import assert from 'node:assert/strict';
import { openLocalDb } from '../../agent/src/local-db.mjs';
import { NO_REPO } from '../src/classify.mjs';
import { titleGuesser } from '../src/guess.mjs';
import { logTurn } from '../src/log.mjs';
import { deleteRecord, resolveProject, saveMemory, updateMemory } from '../src/store.mjs';
import { syncBatch } from '../src/sync.mjs';
import { exportRecords, importRecords } from '../src/transfer.mjs';
import { UI_ROUTES } from '../src/ui.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const DAY = 86400000;
const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-guess-'));
// A database that keeps the text of every query in db.sqls.
const fresh = (t, dir) => {
  if (dir === undefined) dir = tempDir();
  const db = openLocalDb(dir);
  // Windows cannot unlink a database that is still open, so close before removing.
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const prepare = db.prepare;
  db.sqls = [];
  db.prepare = sql => {
    db.sqls.push(sql);
    return prepare(sql);
  };
  return db;
};
const get = async (db, route) => {
  const url = new URL('http://localhost/ui/api/' + route);
  return (await UI_ROUTES[`GET ${url.pathname}`](new Request(url), db)).json();
};
const post = async (db, name, body = {}) => (await UI_ROUTES[`POST /ui/api/${name}`](
  new Request('http://localhost/ui/api/' + name, { method: 'POST', body: JSON.stringify(body) }), db)).json();
const row = (n, repo, files = [], extra) => ({ ext_id: 'g' + n, kind: 'turn', title: 'row ' + n, body: 'x', category: 'tech', repo,
  files: JSON.stringify(files), occurred_at: Date.now() - DAY / 2 + n, ...extra });
const titles = data => data.items.map(i => i.title);
// The guess columns as they are stored, by title.
const stored = async db => Object.fromEntries((await db.prepare('SELECT title, repo_guess, repo_guess_source FROM records WHERE deleted = 0').all()).results
  .map(r => [r.title, [r.repo_guess, r.repo_guess_source]]));
// What SQLite reads for a query, one line per table.
const plan = async (db, sql) => (await db.prepare('EXPLAIN QUERY PLAN ' + sql).all()).results.map(r => r.detail);
const forget = db => db.prepare('UPDATE records SET repo_guess = NULL, repo_guess_source = NULL').run();

test('every way to write a record stores its guess', async t => {
  const db = fresh(t);
  const project = await resolveProject(db, 'local:repos');
  await importRecords(db, { records: [row(1, null, ['C:/w/repos/alpha/a.js']), row(2, 'beta', [], { session: 's' }), row(3, null, [], { session: 's' }), row(4, null)] });
  assert.deepEqual(await stored(db), { 'row 1': ['alpha', 'path'], 'row 2': [null, null], 'row 3': ['beta', 'session'], 'row 4': ['', null] }, 'import');

  // A project called 'repos' takes no repository from a relative path, so a guess is left to make.
  await logTurn(db, { project: 'local:repos', request: 'fix the build', result: 'fixed', files: ['beta/a.js'] });
  assert.deepEqual((await stored(db))['fix the build'], ['beta', 'path'], 'log');

  const turn = { id: 'x1', project_id: project, content_hash: 'h', occurred_at: Date.now(), request: 'sync it', files: ['beta/b.js'] };
  await syncBatch(db, { source: 'test', device: 'pc', turns: [turn] });
  assert.deepEqual((await stored(db))['sync it'], ['beta', 'path'], 'sync');
  await syncBatch(db, { source: 'test', device: 'pc', turns: [{ ...turn, content_hash: 'h2', files: [] }] });
  assert.deepEqual((await stored(db))['sync it'], ['', null], 'a changed record is guessed again');

  const { ref, version } = await saveMemory(db, { title: 'tasukioku の設計', body: 'x' });
  assert.deepEqual((await stored(db))['tasukioku の設計'], ['tasukioku', 'title'], 'save');
  await updateMemory(db, { ref, base_version: version, title: '設計' });
  assert.deepEqual((await stored(db))['設計'], ['', null], 'update');
  await updateMemory(db, { ref, base_version: version + 1, title: 'tasukioku の家計', body: '貯金' });
  assert.deepEqual((await stored(db))['tasukioku の家計'], ['', null], 'the title of a private record is not used');

  await deleteRecord(db, 't2');
  assert.deepEqual((await stored(db))['row 3'], ['', null], 'a deletion takes its vote from the session');
});

test('a later record of a session changes the guesses of the earlier ones', async t => {
  const db = fresh(t);
  const s = { session: 's' };
  await importRecords(db, { records: [row(1, null, [], s)] });
  assert.deepEqual((await stored(db))['row 1'], ['', null]);
  await importRecords(db, { records: [row(2, 'alpha', [], s)] });
  assert.deepEqual((await stored(db))['row 1'], ['alpha', 'session']);
  await importRecords(db, { records: [row(3, 'beta', [], s)] });
  assert.deepEqual((await stored(db))['row 1'], ['', null], 'one of two is not clear');
});

test('the viewer only reads stored guesses, through their index', async t => {
  const db = fresh(t);
  for (let i = 0; i < 3; i += 1) await importRecords(db, { records: Array.from({ length: 20 }, (_, n) => row(i * 20 + n, null, ['C:/w/repos/alpha/a.js'], { session: 's' })) });
  db.sqls.length = 0;
  const first = await get(db, 'records?repo=alpha');
  const second = await get(db, 'records?repo=alpha&before=' + encodeURIComponent(first.next));
  assert.equal(new Set([...titles(first), ...titles(second)]).size, 60);
  assert.deepEqual((await get(db, 'records?repo=alpha&by_repo=1')).repos, [{ name: 'alpha', count: 60 }]);
  assert.equal((await get(db, 'records?repo=alpha&q=row')).items.length, 50);
  assert.equal((await get(db, 'stats')).guessed, 60);
  await get(db, 'sessions');
  await get(db, 'record?ref=' + first.items[0].ref);
  assert.ok(db.sqls.length > 0);
  assert.ok(!db.sqls.some(sql => /WITH loose|^\s*(UPDATE|INSERT)/.test(sql)), 'nothing is guessed or written');

  const plans = async route => {
    db.sqls.length = 0;
    await get(db, route);
    return Promise.all(db.sqls.filter(sql => sql.includes('ORDER BY r.occurred_at DESC')).map(sql => plan(db, sql)));
  };
  // Found by index and already in order, so a page stops after its 50 rows.
  const [named, guessed] = await plans('records?repo=alpha');
  assert.ok(named.some(line => /^SEARCH r .*records_by_repo/.test(line)), named.join('\n'));
  const none = await plans('records?repo=' + encodeURIComponent(NO_REPO));
  assert.equal(none.length, 1);
  for (const lines of [guessed, none[0]]) {
    assert.ok(lines.some(line => /^SEARCH r .*records_by_guess/.test(line)), lines.join('\n'));
    assert.ok(!lines.some(line => line.includes('TEMP B-TREE')), lines.join('\n'));
  }
  for (const lines of await plans('records?session=s&repo=alpha')) assert.ok(lines.some(line => /^SEARCH r .*records_by_session/.test(line)), lines.join('\n'));
});

test('a write does not read every record', async t => {
  const db = fresh(t);
  const project = await resolveProject(db, 'local:repos');
  await importRecords(db, { records: [row(1, 'alpha', [], { session: 's' }), row(2, null, [], { session: 's' })] });
  await syncBatch(db, { source: 'test', device: 'pc', turns: [{ id: 'x', project_id: project, content_hash: 'h', occurred_at: Date.now(), request: 'sync it', session: 's2' }] });
  await logTurn(db, { project: 'local:repos', request: 'log it', result: 'done' });
  const { ref, version } = await saveMemory(db, { title: 'note', body: 'x' });
  await updateMemory(db, { ref, base_version: version, title: 'renamed' });
  await deleteRecord(db, 't1');
  const sqls = [...new Set(db.sqls)].filter(sql => /\brecords\b/.test(sql));
  assert.ok(sqls.some(sql => sql.includes('WITH loose')));
  // Neither a scan nor a search by 'deleted' alone, which finds every record too.
  for (const sql of sqls) for (const line of await plan(db, sql)) assert.ok(!/^SCAN (records|r)\b|\(deleted=\?\)/.test(line), line + '\n' + sql);
});

test('older records are guessed in batches, on request only', async t => {
  const db = fresh(t);
  for (let i = 0; i < 7; i += 1) {
    await importRecords(db, { records: Array.from({ length: 20 }, (_, n) => row(i * 20 + n, null, n ? ['C:/w/repos/alpha/a.js'] : [])) });
  }
  await forget(db);
  const left = async () => { const { guessed, unguessed } = await get(db, 'stats'); return [guessed, unguessed]; };
  assert.equal((await get(db, 'records?repo=alpha')).items.length, 0);
  assert.equal((await get(db, 'records?repo=' + encodeURIComponent(NO_REPO))).items.length, 50, 'shown without a repository until then');
  assert.deepEqual(await left(), [0, 140], 'reading guesses nothing');
  assert.deepEqual(await post(db, 'reindex'), { done: 100, guessed: 100 });
  assert.deepEqual(await left(), [95, 40], 'the latest first');
  assert.deepEqual(await post(db, 'reindex'), { done: 40, guessed: 40 });
  assert.deepEqual(await left(), [133, 0]);
  assert.deepEqual(await post(db, 'reindex'), { done: 0, guessed: 0 }, 'a record without a guess is not tried again');
});

test('an unclassified record is classified before it is guessed', async t => {
  const db = fresh(t);
  await importRecords(db, { records: [row(1, null, [], { title: 'tasukioku の家計', body: '貯金', category: null })] });
  assert.deepEqual(await post(db, 'reindex'), { done: 1, guessed: 0 });
  assert.deepEqual(await post(db, 'reindex'), { done: 1, guessed: 1 });
  const [item] = (await get(db, 'records')).items;
  assert.deepEqual([item.category, item.repo, item.repo_guess], ['money', null, undefined]);
});

test('guessing again uses repositories that became known later, and writes only changes', async t => {
  const db = fresh(t);
  await importRecords(db, { records: [row(1, null, ['alpha/a.js'])] });
  await importRecords(db, { records: [row(2, 'alpha')] });
  assert.deepEqual((await stored(db))['row 1'], ['', null]);
  assert.deepEqual(await post(db, 'reguess', { after: 0 }), { done: 1, next: null });
  assert.deepEqual((await stored(db))['row 1'], ['alpha', 'path']);
  db.sqls.length = 0;
  await post(db, 'reguess', { after: 0 });
  assert.ok(!db.sqls.some(sql => sql.startsWith('UPDATE')));

  for (let i = 1; i <= 6; i += 1) await importRecords(db, { records: Array.from({ length: 20 }, (_, n) => row(i * 20 + n, null)) });
  const page = await post(db, 'reguess', { after: 0 });
  assert.equal(page.done, 100);
  assert.deepEqual(await post(db, 'reguess', { after: page.next }), { done: 21, next: null });
});

test('a record is saved even if its guess fails, and is guessed later', async t => {
  const db = fresh(t);
  t.mock.method(console, 'error', () => {});
  const { prepare } = db;
  db.prepare = sql => {
    if (sql.includes('WITH loose')) throw new Error('no database');
    return prepare(sql);
  };
  await saveMemory(db, { title: 'tasukioku の設計', body: 'x' });
  db.prepare = prepare;
  assert.deepEqual(await stored(db), { 'tasukioku の設計': [null, null] });
  assert.equal((await post(db, 'reindex')).done, 1);
  assert.deepEqual(await stored(db), { 'tasukioku の設計': ['tasukioku', 'title'] });
});

const STORING = "SET repo_guess = j.value ->> 'repo'";
// Makes the queries that contain this text fail, until the function it gives is called.
const breakOn = (db, part) => {
  const { prepare } = db;
  // Such a query fails only when it is run, so that a batch has already started.
  db.prepare = sql => prepare(sql.includes(part) ? 'SELECT * FROM no_such_table' : sql);
  return () => { db.prepare = prepare; };
};
// Runs a task once, right before guesses are stored: after they were worked out from what was read.
const beforeStoring = (db, task) => {
  const { prepare } = db;
  const state = { ran: false };
  db.prepare = sql => {
    if (!sql.includes(STORING)) return prepare(sql);
    return { bind: (...values) => ({ run: async () => {
      db.prepare = prepare;
      await task();
      state.ran = true;
      return prepare(sql).bind(...values).run();
    } }) };
  };
  return state;
};
// The stored repositories of a session, by title.
const repos = async (db, session) => Object.fromEntries((await db.prepare('SELECT title, repo FROM records WHERE deleted = 0 AND session = ?').bind(session).all()).results
  .map(r => [r.title, r.repo]));

// 'row 1' is the only record of the session 's' with a repository. LEAVING has the ways to take it out of there.
const votedSession = db => importRecords(db, { records: [row(1, 'beta', [], { session: 's' }), row(2, null, [], { session: 's' }),
  row(3, null, ['beta/a.js'], { session: 's' }), row(4, 'alpha', [], { session: 'other' }), row(5, null, [], { session: 'other' })] });
const LEAVING = {
  delete: db => deleteRecord(db, 't1'),
  import: db => importRecords(db, { records: [row(1, 'beta', [], { session: 'elsewhere', occurred_at: Date.now() })] }),
  sync: async db => syncBatch(db, { source: 'test', device: 'pc', turns: [{ id: 'g1', project_id: await resolveProject(db, 'local:repos'),
    content_hash: 'moved', occurred_at: Date.now(), request: 'moved', session: 'elsewhere' }] }),
};

test('a session that loses a vote is guessed again, also when the record moves to another session', async t => {
  for (const [name, leave] of Object.entries(LEAVING)) {
    const db = fresh(t);
    await votedSession(db);
    assert.deepEqual((await stored(db))['row 2'], ['beta', 'session'], name);
    await leave(db);
    const after = await stored(db);
    assert.deepEqual(after['row 2'], ['', null], name);
    assert.deepEqual(after['row 5'], ['alpha', 'session'], `${name}: another session is left alone`);
  }
});

test('a guess from former votes does not stay when guessing again fails', async t => {
  t.mock.method(console, 'error', () => {});
  for (const [name, leave] of Object.entries(LEAVING)) {
    for (const part of ['WITH loose', STORING]) {
      const db = fresh(t);
      await votedSession(db);
      const repair = breakOn(db, part);
      await leave(db);
      repair();
      const after = await stored(db);
      assert.deepEqual(after['row 2'], [null, null], `${name}: waits to be guessed`);
      assert.deepEqual(after['row 3'], ['beta', 'path'], `${name}: does not depend on votes`);
      assert.deepEqual(after['row 5'], ['alpha', 'session'], `${name}: another session is left alone`);
      await post(db, 'reindex');
      assert.deepEqual((await stored(db))['row 2'], ['', null], name);
    }
  }
});

test('nor does it stay when a vote is added', async t => {
  t.mock.method(console, 'error', () => {});
  const db = fresh(t);
  await votedSession(db);
  const repair = breakOn(db, 'WITH loose');
  await importRecords(db, { records: [row(6, 'alpha', [], { session: 's' })] });
  repair();
  assert.deepEqual((await stored(db))['row 2'], [null, null]);
  await post(db, 'reindex');
  assert.deepEqual((await stored(db))['row 2'], ['', null], 'one of two is not clear');
});

test('a guess is not stored over a change made while it was worked out', async t => {
  const title = 'tasukioku の設計';
  const note = db => saveMemory(db, { title, body: 'x' });
  const rename = change => (db, { ref, version }) => updateMemory(db, { ref, base_version: version, ...change });
  // What is saved, what changes it meanwhile, and the title of the record to look at, which must end without a guess.
  const cases = {
    'it became private': [note, rename({ title: 'tasukioku の家計', body: '貯金' }), 'tasukioku の家計'],
    'another title': [note, rename({ title: '設計' }), '設計'],
    'a newer copy with the same version': [db => importRecords(db, { records: [row(1, null, [], { title })] }),
      db => importRecords(db, { records: [row(1, null, [], { title: '整理', occurred_at: Date.now() })] }), '整理'],
    'votes of its session': [votedSession, LEAVING.delete, 'row 2'],
  };
  for (const [name, [save, change, changed]] of Object.entries(cases)) {
    const db = fresh(t);
    const saved = await save(db);
    // So that there is something to store.
    await db.prepare("UPDATE records SET repo_guess = 'former', repo_guess_source = NULL WHERE repo IS NULL").run();
    const state = beforeStoring(db, () => change(db, saved));
    await post(db, 'reguess', { after: 0 });
    assert.ok(state.ran, name);
    assert.deepEqual((await stored(db))[changed], ['', null], name);
  }

  // Only the category changes, and the guess is the same as before.
  const db = fresh(t);
  await note(db);
  await db.prepare("UPDATE records SET repo_guess = '', repo_guess_source = NULL").run();
  const state = beforeStoring(db, () => db.prepare("UPDATE records SET category = 'money'").run());
  await post(db, 'reguess', { after: 0 });
  assert.ok(state.ran);
  assert.deepEqual((await stored(db))[title], ['', null], 'category alone');
});

// A call classifies 100 records, the latest first: here alpha and the records without paths, but none of beta.
const splitSession = async db => {
  const unclassified = { session: 's', category: null };
  const records = [
    ...Array.from({ length: 10 }, (_, n) => row(n, null, ['C:/w/repos/beta/a.js'], unclassified)),
    ...Array.from({ length: 94 }, (_, n) => row(10 + n, null, [], { category: null })),
    ...Array.from({ length: 5 }, (_, n) => row(104 + n, null, [], { ...unclassified, title: 'pathless ' + n })),
    row(109, null, ['C:/w/repos/alpha/a.js'], { ...unclassified, title: 'alpha' }),
  ];
  for (let i = 0; i < records.length; i += 20) await importRecords(db, { records: records.slice(i, i + 20) });
};
const pathless = async db => Object.entries(await repos(db, 's')).filter(([title]) => title.startsWith('pathless')).map(([, repo]) => repo);

test('a session shares its repository only when all of its records are classified', async t => {
  const db = fresh(t);
  const project = await resolveProject(db, 'local:repos');
  await splitSession(db);
  assert.deepEqual(await post(db, 'reindex'), { done: 100, guessed: 0 });
  assert.equal((await get(db, 'stats')).pending, 10);
  assert.equal((await repos(db, 's')).alpha, 'alpha', 'the only repository known so far');
  assert.deepEqual(await pathless(db), Array(5).fill(null));
  await syncBatch(db, { source: 'test', device: 'pc', turns: [{ id: 'x', project_id: project, content_hash: 'h', occurred_at: Date.now(),
    request: 'pathless sync', session: 's' }] });
  assert.deepEqual(await pathless(db), Array(6).fill(null), 'a sync does not decide early either');

  assert.deepEqual(await post(db, 'reindex'), { done: 10, guessed: 0 });
  assert.deepEqual(await pathless(db), Array(6).fill('beta'));
  assert.equal((await repos(db, 's')).alpha, 'alpha');
});

test('records are not classified when sharing fails, so that the next call does both', async t => {
  const db = fresh(t);
  await splitSession(db);
  await post(db, 'reindex');
  const repair = breakOn(db, 'SET repo = s.repo');
  await assert.rejects(post(db, 'reindex'));
  repair();
  assert.equal((await get(db, 'stats')).pending, 10);
  assert.deepEqual(await post(db, 'reindex'), { done: 10, guessed: 0 });
  assert.deepEqual(await pathless(db), Array(5).fill('beta'));
});

test('a sync stores nothing when sharing fails, so that it can be sent again', async t => {
  const db = fresh(t);
  const project = await resolveProject(db, 'local:repos');
  const turn = (id, files) => ({ id, project_id: project, content_hash: 'h', occurred_at: Date.now(), request: id, session: 's', files });
  const payload = { source: 'test', device: 'pc', turns: [turn('one', ['C:/w/repos/alpha/a.js']), turn('two', [])] };
  const repair = breakOn(db, 'SET repo = s.repo');
  await assert.rejects(syncBatch(db, payload));
  repair();
  assert.deepEqual(await repos(db, 's'), {});
  await syncBatch(db, payload);
  assert.deepEqual(await repos(db, 's'), { one: 'alpha', two: 'alpha' });
});

test('guesses are not exported', async t => {
  const db = fresh(t);
  await importRecords(db, { records: [row(1, null, ['C:/w/repos/alpha/a.js'])] });
  const { records: [record] } = await exportRecords(db);
  assert.equal(record.repo, null);
  assert.ok(!('repo_guess' in record) && !('repo_guess_source' in record));
});

test('a database from before the guess columns is upgraded, and its records wait to be guessed', async t => {
  const dir = tempDir();
  const old = new DatabaseSync(path.join(dir, 'memory.db'));
  old.exec('CREATE TABLE _migrations (name TEXT PRIMARY KEY)');
  for (const name of fs.readdirSync(MIGRATIONS).filter(n => n.endsWith('.sql') && n < '0005').sort()) {
    old.exec(fs.readFileSync(path.join(MIGRATIONS, name), 'utf8'));
    old.prepare('INSERT INTO _migrations (name) VALUES (?)').run(name);
  }
  old.prepare("INSERT INTO records (kind, title, body, category, files, occurred_at) VALUES ('turn', 'old', 'x', 'tech', ?, 1)").run('["C:/w/repos/alpha/a.js"]');
  old.close();

  const db = fresh(t, dir);
  assert.deepEqual(await stored(db), { old: [null, null] });
  assert.equal((await get(db, 'stats')).unguessed, 1);
  assert.equal((await get(db, 'records')).items[0].repo, null);
  assert.equal((await post(db, 'reindex')).done, 1);
  const [item] = (await get(db, 'records?repo=alpha')).items;
  assert.deepEqual([item.title, item.repo, item.repo_guess], ['old', 'alpha', 'path']);
});

test('a period limits the records shown, not what the guesses are based on', async t => {
  const db = fresh(t);
  const old = { session: 's', occurred_at: Date.now() - 20 * DAY };
  await importRecords(db, { records: [row(1, 'alpha', [], old), row(2, 'alpha', [], old), row(3, null, [], old), row(4, null, [], { session: 's' }),
    row(5, 'beta', [], { session: 's' }), row(6, null, ['C:/w/repos/alpha/a.js']), row(7, null)] });
  const week = 'records?days=7&repo=';
  assert.deepEqual(titles(await get(db, week + 'alpha')), ['row 6', 'row 4'], 'older records of the session still decide');
  assert.deepEqual(titles(await get(db, week + encodeURIComponent(NO_REPO))), ['row 7']);
  assert.deepEqual(titles(await get(db, 'records?session=s&repo=alpha')), ['row 4', 'row 3', 'row 2', 'row 1']);
});

test('a title names a repository only when the name is distinctive and the only one', () => {
  const guess = titleGuesser(['Irodori-CPU', 'shared-memory', 'alpha', 'next.js', 'docs', 'android', 'memo', '.claude', 'api', '2026']);
  for (const [title, repo] of [
    ['irodori-cpuの音声合成を試す', 'Irodori-CPU'], ['「shared-memory」を更新', 'shared-memory'], ['alpha: fix alpha', 'alpha'], ['next.js の更新', 'next.js'],
    ['Tasukiokuの画面を直す', 'tasukioku'], ['tasukiroku と tasuki-memory の改名', 'tasukioku'], ['claude-mem から shared-memory へ移す', 'shared-memory'],
    ['alpha と shared-memory を比べる', null], ['alpha-tools を直す', null], ['my_alpha と alphabet', null], ['nextajs', null],
    ['docs と android と memo と .claude と api の整理 2026', null], ['画面を直す', null], ['', null],
  ]) assert.equal(guess(title), repo, title);
  assert.equal(titleGuesser([])('claude-mem を入れる'), null, 'an alias needs the repository it stands for');
  assert.equal(titleGuesser(['shared-memory', 'claude-mem'])('claude-mem を直す'), 'claude-mem', 'a stored name is not an alias');
  assert.equal(titleGuesser(['Tasukioku'])('tasukiroku を直す'), 'Tasukioku', 'spelled as it is stored');
});

test('a dot inside a longer name is not the end of a name in a title, but a period is', () => {
  assert.equal(titleGuesser(['next'])('next.js の更新'), null);
  assert.equal(titleGuesser(['next', 'next.js'])('next.js の更新'), 'next.js');
  const guess = titleGuesser(['alpha']);
  for (const [title, repo] of [
    ['foo.alpha を直す', null], ['alpha.js を直す', null],
    ['fix alpha.', 'alpha'], ['Fix alpha. Next, the docs', 'alpha'], ['Done. alpha を直す', 'alpha'], ['alpha.を直す', 'alpha'],
  ]) assert.equal(guess(title), repo, title);
});

test('stored names that differ only in case are not guessed from a title', () => {
  for (const names of [['FooBar', 'foobar', 'alpha'], ['foobar', 'FooBar', 'alpha'], ['FooBar', 'FOOBAR', 'alpha']]) {
    const guess = titleGuesser(names);
    for (const [title, repo] of [['foobar を直す', null], ['FooBar を直す', null], ['alpha を直す', 'alpha'], ['FooBar と alpha', 'alpha']]) {
      assert.equal(guess(title), repo, `${names}: ${title}`);
    }
  }
  assert.equal(titleGuesser(['Tasukioku', 'tasukioku'])('tasukiroku を直す'), null, 'an alias does not choose one of them');
  assert.equal(titleGuesser(['shared-memory', 'Claude-Mem', 'claude-mem'])('claude-mem を直す'), null, 'nor does it replace them');
});

test('a title is used after paths and the session, and counts and filters like the other guesses', async t => {
  const db = fresh(t);
  const named = { title: 'alpha を直す' };
  await importRecords(db, { records: [
    row(1, 'alpha'),
    row(2, 'beta', [], { session: 's' }),
    row(3, null, [], named),
    row(4, null, [], { ...named, session: 's' }),
    row(5, null, ['beta/a.js'], named),
    row(6, null, ['alpha/a.js', 'beta/a.js'], named),
    row(7, null, [], { title: 'alpha と beta' }),
    row(8, null, [], { title: '整理', body: 'alpha' }),
    row(9, null, [], { ...named, category: 'health' }),
    row(10, null, [], { title: 'tasukioku の設計', session: 'alone', next_steps: 'go on' }),
  ] });
  const expected = [['alpha', undefined], ['beta', undefined], ['alpha', 'title'], ['beta', 'session'], ['beta', 'path'],
    // Paths that disagree, two names, a name only in the body, and a title that is held back.
    [null, undefined], [null, undefined], [null, undefined], [null, undefined], ['tasukioku', 'title']];
  const shown = data => [...data.items].reverse().map(i => [i.repo, i.repo_guess]);
  const plain = await get(db, 'records');
  assert.deepEqual(shown(plain), expected);
  assert.ok(plain.items.every(i => !('repo_guess_source' in i)));
  const counted = await get(db, 'records?by_repo=1');
  assert.deepEqual(shown(counted), expected);

  const counts = { alpha: 2, beta: 3, tasukioku: 1, [NO_REPO]: 4 };
  const byName = list => Object.fromEntries(list.map(r => [r.name, r.count]));
  assert.deepEqual(byName(counted.repos), counts);
  const stats = await get(db, 'stats');
  assert.deepEqual([byName(stats.repo), stats.guessed], [counts, 4]);
  for (const [name, count] of Object.entries(counts)) assert.equal((await get(db, 'records?repo=' + encodeURIComponent(name))).items.length, count, name);
  assert.deepEqual(titles(await get(db, 'records?next_steps=1&repo=tasukioku')), ['tasukioku の設計']);

  const detail = await get(db, 'record?ref=' + plain.items[0].ref);
  assert.deepEqual([detail.repo, detail.repo_guess], ['tasukioku', 'title']);
  const session = (await get(db, 'sessions')).items.find(i => i.session === 'alone');
  assert.deepEqual([session.repos, session.guessed_repos], [[], ['tasukioku']]);
});
