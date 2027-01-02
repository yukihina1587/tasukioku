import test from 'node:test';
import assert from 'node:assert/strict';
import { openLocalDb } from '../../agent/src/local-db.mjs';
import { NO_REPO } from '../src/classify.mjs';
import { titleGuesser } from '../src/guess.mjs';
import { logTurn } from '../src/log.mjs';
import { resolveProject, saveMemory, updateMemory } from '../src/store.mjs';
import { syncBatch } from '../src/sync.mjs';
import { importRecords } from '../src/transfer.mjs';
import { UI_ROUTES } from '../src/ui.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DAY = 86400000;

// A database that keeps the text of every guess query in db.guessed.
const fresh = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-guess-'));
  const db = openLocalDb(dir);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const prepare = db.prepare;
  db.guessed = [];
  db.prepare = sql => {
    if (sql.includes('WITH loose')) db.guessed.push(sql);
    return prepare(sql);
  };
  return db;
};
const get = async (db, route) => {
  const url = new URL('http://localhost/ui/api/' + route);
  return (await UI_ROUTES[`GET ${url.pathname}`](new Request(url), db)).json();
};
const post = async (db, name, body) => (await UI_ROUTES[`POST /ui/api/${name}`](
  new Request('http://localhost/ui/api/' + name, { method: 'POST', body: JSON.stringify(body) }), db)).json();
const row = (n, repo, files = [], extra) => ({ ext_id: 'g' + n, kind: 'turn', title: 'row ' + n, body: 'x', category: 'tech', repo,
  files: JSON.stringify(files), occurred_at: Date.now() - DAY / 2 + n, ...extra });
const titles = data => data.items.map(i => i.title);

test('pages, searches and requests at the same time share one set of guesses', async t => {
  const db = fresh(t);
  for (let i = 0; i < 3; i += 1) await importRecords(db, { records: Array.from({ length: 20 }, (_, n) => row(i * 20 + n, null, ['C:/w/repos/alpha/a.js'])) });
  const [first, counted, stats] = await Promise.all([get(db, 'records?repo=alpha'), get(db, 'records?repo=alpha&by_repo=1'), get(db, 'stats')]);
  assert.deepEqual(counted.repos, [{ name: 'alpha', count: 60 }]);
  assert.equal(stats.guessed, 60);
  const second = await get(db, 'records?repo=alpha&before=' + encodeURIComponent(first.next));
  assert.equal(new Set([...titles(first), ...titles(second)]).size, 60);
  assert.equal((await get(db, 'records?repo=alpha&q=row')).items.length, 50);
  assert.equal(db.guessed.length, 1);
});

test('every write that may change a guess drops the kept ones', async t => {
  const db = fresh(t);
  const project = await resolveProject(db, 'local:repos');
  const count = async () => (await get(db, 'stats')).guessed;
  assert.equal(await count(), 0);
  await importRecords(db, { records: [row(1, null, ['C:/w/repos/alpha/a.js']), row(2, 'beta', [], { session: 's' }), row(3, null, [], { session: 's' })] });
  assert.equal(await count(), 2, 'import');
  const { items } = await get(db, 'records?repo=alpha');
  await post(db, 'delete', { ref: items[0].ref });
  assert.equal(await count(), 1, 'delete');
  // A project called 'repos' takes no repository from a relative path, so a guess is left to make.
  await logTurn(db, { project: 'local:repos', request: 'fix the build', result: 'fixed', files: ['beta/a.js'] });
  assert.equal(await count(), 2, 'log');
  const turn = { id: 'x1', project_id: project, content_hash: 'h', occurred_at: Date.now(), request: 'sync it', files: ['beta/b.js'] };
  await syncBatch(db, { source: 'test', device: 'pc', turns: [turn] });
  assert.equal(await count(), 3, 'sync');
  // With nothing left to classify, this stores the repository of the session.
  assert.equal((await post(db, 'reindex', {})).done, 0);
  assert.equal(await count(), 2, 'reindex');
});

test('kept guesses expire, as another isolate cannot drop them', async t => {
  const db = fresh(t);
  await importRecords(db, { records: [row(1, null, ['C:/w/repos/alpha/a.js'])] });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  assert.equal((await get(db, 'stats')).guessed, 1);
  // Written past the Worker code, like a write from another isolate.
  await db.prepare("UPDATE records SET files = '[]'").run();
  t.mock.timers.tick(59000);
  assert.equal((await get(db, 'stats')).guessed, 1);
  t.mock.timers.tick(2000);
  assert.equal((await get(db, 'stats')).guessed, 0);
  assert.equal(db.guessed.length, 2);
});

test('a session or a period limits the records read, not what the guesses are based on', async t => {
  const db = fresh(t);
  const old = { session: 's', occurred_at: Date.now() - 20 * DAY };
  await importRecords(db, { records: [row(1, 'alpha', [], old), row(2, 'alpha', [], old), row(3, null, [], old), row(4, null, [], { session: 's' }),
    row(5, 'beta', [], { session: 's' }), row(6, null, ['C:/w/repos/alpha/a.js']), row(7, null)] });
  const week = 'records?days=7&repo=';
  assert.deepEqual(titles(await get(db, week + 'alpha')), ['row 6', 'row 4'], 'older records of the session still decide');
  assert.deepEqual(titles(await get(db, week + encodeURIComponent(NO_REPO))), ['row 7']);
  assert.equal(db.guessed.length, 1);
  assert.match(db.guessed[0], /AND occurred_at >= \?/);
  assert.deepEqual(titles(await get(db, 'records?session=s&repo=alpha')), ['row 4', 'row 3', 'row 2', 'row 1']);
  assert.equal(db.guessed.length, 2);
  assert.match(db.guessed[1], /AND session = \?/);

  // The guesses for all records cover every search, and give the same answer.
  const limited = await get(db, week + 'alpha&by_repo=1');
  await get(db, 'stats');
  assert.deepEqual(await get(db, week + 'alpha&by_repo=1'), limited);
  assert.equal(db.guessed.length, 3);
});

test('a request does not wait for guesses that never come, and a failure is not kept', async t => {
  const db = fresh(t);
  await importRecords(db, { records: [row(1, null, ['C:/w/repos/alpha/a.js'])] });
  const { prepare } = db;
  const replace = all => {
    db.prepare = sql => {
      if (!sql.includes('WITH loose')) return prepare(sql);
      db.prepare = prepare;
      const statement = { bind: () => statement, all };
      return statement;
    };
  };
  replace(() => new Promise(() => {}));
  // Like a request whose client went away: its query never answers.
  get(db, 'records?repo=alpha');
  assert.deepEqual(titles(await get(db, 'records?repo=alpha')), ['row 1']);

  await importRecords(db, { records: [row(2, null, ['C:/w/repos/alpha/b.js'])] });
  replace(async () => { throw new Error('no database'); });
  await assert.rejects(get(db, 'records?repo=alpha'), /no database/);
  assert.deepEqual(titles(await get(db, 'records?repo=alpha')), ['row 2', 'row 1']);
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
  // First a page that guesses only for its own records, then one that uses the kept guesses.
  const plain = await get(db, 'records');
  assert.deepEqual(shown(plain), expected);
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

test('saving or renaming a note drops the kept guesses', async t => {
  const db = fresh(t);
  const count = async () => (await get(db, 'stats')).guessed;
  assert.equal(await count(), 0);
  const { ref, version } = await saveMemory(db, { title: 'tasukioku の設計', body: 'x' });
  assert.equal(await count(), 1);
  await updateMemory(db, { ref, base_version: version, title: '設計' });
  assert.equal(await count(), 0);
});
