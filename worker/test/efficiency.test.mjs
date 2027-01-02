// Searches that leave out words matching everything, and statistics that read each record once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openLocalDb } from '../../agent/src/local-db.mjs';
import { relatedHint } from '../../recorder/src/related.mjs';
import { withoutParticles } from '../../spec/particles.mjs';
import { PRIVATE_CATEGORIES } from '../src/classify.mjs';
import { countNames } from '../src/guess.mjs';
import worker from '../src/index.mjs';
import { countOpens, openStats } from '../src/opens.mjs';
import { deleteRecord, searchRecords } from '../src/store.mjs';
import { importRecords } from '../src/transfer.mjs';

const DAY = 86400000;

// A database that keeps the text of every query in db.sqls.
const fresh = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-efficiency-'));
  const db = openLocalDb(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { prepare } = db;
  db.sqls = [];
  db.prepare = sql => {
    db.sqls.push(sql);
    return prepare(sql);
  };
  return db;
};
const call = (db, pathname, body, token = 'mcp-t') => worker.fetch(new Request('http://localhost' + pathname, {
  method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}` }, body: body && JSON.stringify(body),
}), { DB: db, SYNC_TOKEN: 'sync-t', MCP_TOKEN: 'mcp-t' });
const load = async (db, records) => {
  for (let i = 0; i < records.length; i += 20) await importRecords(db, { records: records.slice(i, i + 20) });
};
const row = (n, extra) => ({ ext_id: 'e' + n, kind: 'turn', project: 'local:demo', title: 'row ' + n, body: 'x', category: 'tech', occurred_at: Date.now() - DAY / 2 + n, ...extra });
const titles = items => items.map(item => item.title).sort();
const plan = async (db, sql) => (await db.prepare('EXPLAIN QUERY PLAN ' + sql).all()).results.map(r => r.detail);

test('particles and auxiliary verbs are left out of a query, unless nothing else is left', async t => {
  assert.deepEqual(withoutParticles(['検索', 'の', '設計', 'です']), ['検索', '設計']);
  assert.deepEqual(withoutParticles(['まとめ', 'と', 'やりとり']), ['まとめ', 'やりとり'], 'other words in hiragana stay');
  assert.deepEqual(withoutParticles(['の', 'は']), ['の', 'は']);
  assert.deepEqual(withoutParticles([]), []);

  const db = fresh(t);
  await load(db, [row(1, { title: '検索の設計' }), row(2, { title: '画面の色' }), row(3, { title: '設計' })]);
  const search = async query => titles(await searchRecords(db, { query }));
  assert.deepEqual(await search('検索の設計'), ['検索の設計', '設計'], 'sharing only a particle is no match');
  assert.deepEqual(await search('の'), ['検索の設計', '画面の色'].sort(), 'the stored words still have it');
});

test('related records are found by title only, within the project, without private ones', async t => {
  const db = fresh(t);
  await load(db, [
    row(1, { title: '日付の表示', type: 'bugfix', session: 's1' }),
    row(2, { title: '別の話', body: '日付' }),
    row(3, { title: '日付と家計', category: 'money' }),
    row(4, { title: '日付の計算', project: 'local:other' }),
    row(5, { title: '日付の削除' }),
    row(6, { title: '画面の色' }),
  ]);
  await deleteRecord(db, 't5');
  db.sqls.length = 0;
  const related = async body => (await (await call(db, '/v1/related', { words: ['日付'], project: 'local:demo', ...body })).json()).items;
  assert.deepEqual(await related(), [{ ref: 't1', type: 'bugfix', title: '日付の表示', session: 's1' }]);
  assert.deepEqual(titles(await related({ words: ['日付', '画面'] })), ['日付の表示', '画面の色'].sort());
  assert.deepEqual(titles(await related({ include_private: true })), ['日付と家計', '日付の表示'].sort());
  assert.deepEqual(titles(await related({ include_private: 'yes' })), ['日付の表示'], 'only a real true counts');
  assert.deepEqual(await related({ project: 'local:unknown' }), []);
  assert.deepEqual(await related({ words: ['") OR tok_body : ("x'] }), [], 'a word stays a word');

  // The text index comes first, and each match is looked up by its key.
  const lines = await plan(db, db.sqls.find(sql => sql.includes('records_fts')));
  assert.match(lines[0], /^SCAN f VIRTUAL TABLE/);
  assert.match(lines[1], /^SEARCH r USING INTEGER PRIMARY KEY/);

  assert.equal((await call(db, '/v1/related', { words: ['日付'], project: 'local:demo' }, 'sync-t')).status, 401);
  for (const body of [{}, { words: [] }, { words: '日付' }, { words: [1] }, { words: Array(13).fill('a') }, { words: ['a'], project: null }]) {
    assert.equal((await call(db, '/v1/related', { project: 'local:demo', ...body })).status, 400, JSON.stringify(body));
  }
  const { result } = await (await call(db, '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
  assert.deepEqual(Object.keys(result.tools.find(tool => tool.name === 'search').inputSchema.properties), ['query', 'project', 'type', 'limit'], 'not an option of the public search');
});

test('a title sharing a common word too is not crowded out by a frequent name', async t => {
  const db = fresh(t);
  const title = 'tasukioku の設定を見直した';
  await load(db, [
    // The oldest and by far the longest, so that neither bm25 nor the time helps it.
    row(0, { title, body: Array.from({ length: 300 }, (_, n) => 'word' + n).join(' ') }),
    ...Array.from({ length: 35 }, (_, n) => row(n + 1, { title: 'tasukioku ' + (n + 1) })),
    ...Array.from({ length: 5 }, (_, n) => row(n + 50, { title: '設定 ' + n })),
  ]);
  const related = async body => (await (await call(db, '/v1/related', { words: ['tasukioku'], project: 'local:demo', ...body })).json()).items;
  const without = await related();
  assert.equal(without.length, 30);
  assert.ok(!without.some(item => item.title === title), 'the records do crowd it out without the common word');
  const items = await related({ common: ['設定'] });
  assert.equal(items.length, 30);
  assert.equal(items[0].title, title);
  assert.ok(items.every(item => item.title.startsWith('tasukioku')), 'a common word alone brings up nothing');
  assert.deepEqual(await related({ common: ['tasukioku', 'TASUKIOKU'] }), without, 'a repeated word counts once');
  assert.deepEqual(await related({ common: [] }), without);
  assert.deepEqual(await related({ common: null }), without);
  assert.deepEqual(await related({ common: ['") OR tok_body : ("x', "' OR 1 --"] }), without, 'a common word stays a word');
  for (const common of ['設定', [1], [''], Array(13).fill('a')]) {
    assert.equal((await call(db, '/v1/related', { words: ['tasukioku'], common, project: 'local:demo' })).status, 400, JSON.stringify(common));
  }

  // The whole way from the prompt to the hint.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-hint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'mcp-token'), 'mcp-t');
  t.mock.method(globalThis, 'fetch', (url, init) => worker.fetch(new Request(url, init), { DB: db, SYNC_TOKEN: 'sync-t', MCP_TOKEN: 'mcp-t' }));
  const hint = await relatedHint({ endpoint: 'http://localhost', dir }, 'local:demo', 'tasukioku の設定', { seen: [], session: 'me' });
  assert.deepEqual(hint.refs, [items[0].ref]);
  assert.ok(hint.text.includes(title));
});

// The statistics as they were counted before, one query for each part.
async function separateStats(db) {
  const all = async sql => (await db.prepare(sql).all()).results;
  const one = async sql => (await all(sql))[0].n;
  const group = (column, from = 'records r') => all(`SELECT COALESCE(${column}, '-') AS name, COUNT(*) AS count FROM ${from} WHERE r.deleted = 0 GROUP BY 1`);
  const withProject = 'records r LEFT JOIN projects p ON p.id = r.project_id';
  const now = Date.now();
  return {
    repo: countNames(await all("SELECT COALESCE(repo, NULLIF(repo_guess, '')) AS name, COUNT(*) AS count FROM records WHERE deleted = 0 GROUP BY 1")),
    guessed: await one("SELECT COUNT(*) AS n FROM records WHERE deleted = 0 AND repo IS NULL AND repo_guess <> ''"),
    category: await group('r.category'), kind: await group('r.kind'), type: await group('r.type'), tool: await group('r.tool'), project: await group('p.key', withProject),
    pending: await one('SELECT COUNT(*) AS n FROM records WHERE deleted = 0 AND category IS NULL'),
    unguessed: await one('SELECT COUNT(*) AS n FROM records WHERE deleted = 0 AND repo IS NULL AND repo_guess IS NULL'),
    private: PRIVATE_CATEGORIES,
    opened: await openStats(db),
    // Copied, as a row from SQLite is not a plain object.
    counts: { ...await db.prepare(`SELECT COUNT(*) AS total, SUM(occurred_at >= ?) AS today, SUM(occurred_at >= ?) AS week, MAX(occurred_at) AS latest
      FROM records WHERE deleted = 0`).bind(now - DAY, now - 7 * DAY).first() },
  };
}
const GROUPS = ['repo', 'category', 'kind', 'type', 'tool', 'project'];
// The order of equal counts was never fixed, so the lists are compared by name.
const byName = stats => ({ ...stats, ...Object.fromEntries(GROUPS.map(name => [name, Object.fromEntries(stats[name].map(r => [r.name, r.count]))])) });

test('the statistics match separate counts, and read each record once', async t => {
  const db = fresh(t);
  const pick = (list, n) => list[n % list.length];
  await load(db, Array.from({ length: 120 }, (_, n) => row(n, {
    kind: pick(['turn', 'finding', 'note'], n),
    // '-' as a real value is counted with the missing ones, as before, but not for a repository.
    type: pick([null, 'decision', 'caution', '-', null, 'change', 'bugfix'], n),
    tool: pick([null, 'codex', 'claude-code', '-'], n),
    category: pick(['tech', 'money', null, 'work', 'health'], n),
    project: pick([null, 'local:a', 'local:b'], n + (n >> 3)),
    repo: pick([null, 'alpha', null, '-', 'beta'], n >> 1),
    files: pick(['[]', '["C:/w/repos/alpha/a.js"]', '["C:/w/repos/gamma/a.js"]'], n),
    // Between 0 and 11.9 days old, away from the limits of a day and a week.
    occurred_at: Date.now() - Math.floor((n + 0.5) * DAY / 10),
  })));
  await db.prepare('UPDATE records SET repo_guess = NULL, repo_guess_source = NULL WHERE ref % 11 = 0').run();
  await deleteRecord(db, 't1');
  await countOpens(db, [{ ref: 4 }, { ref: 5 }]);
  await countOpens(db, [{ ref: 4 }]);

  const expected = await separateStats(db);
  for (const name of ['guessed', 'pending', 'unguessed']) assert.ok(expected[name] > 0, `${name} is covered`);
  assert.ok(expected.counts.today < expected.counts.week && expected.counts.week < expected.counts.total);
  db.sqls.length = 0;
  const stats = await (await call(db, '/ui/api/stats')).json();
  const sqls = [...db.sqls];
  assert.deepEqual(byName(stats), byName(expected));
  assert.deepEqual(Object.keys(stats).sort(), Object.keys(expected).sort());
  for (const name of GROUPS) assert.deepEqual(stats[name].map(r => r.count), stats[name].map(r => r.count).sort((a, b) => b - a), `${name}: the largest first`);

  const lines = (await Promise.all(sqls.map(sql => plan(db, sql)))).flat();
  assert.equal(lines.filter(line => /^SCAN records\b/.test(line)).length, 1, lines.join('\n'));
  assert.equal(sqls.filter(sql => /\bGROUP BY\b/.test(sql)).length, 1);
});

test('the statistics of an empty database, and of one without recent records', async t => {
  const db = fresh(t);
  const stats = async () => (await call(db, '/ui/api/stats')).json();
  const empty = await stats();
  for (const name of GROUPS) assert.deepEqual(empty[name], []);
  assert.deepEqual(empty.counts, { total: 0, today: 0, week: 0, latest: null });
  const at = Date.now() - 20 * DAY;
  await load(db, [row(1, { occurred_at: at })]);
  assert.deepEqual((await stats()).counts, { total: 1, today: 0, week: 0, latest: at });
});

test('what agents opened can be asked for without reading the other records', async t => {
  const db = fresh(t);
  await load(db, [row(1), row(2, { category: 'health' }), row(3)]);
  await countOpens(db, [{ ref: 1 }, { ref: 2 }]);
  db.sqls.length = 0;
  const response = await call(db, '/ui/api/opened');
  const sqls = [...db.sqls];
  assert.deepEqual(await response.json(), { opened: { records: 2, total: 2, top: [{ ref: 't1', title: 'row 1', count: 1 }] } }, 'the title of a private record is left out');
  for (const line of (await Promise.all(sqls.map(sql => plan(db, sql)))).flat()) assert.ok(!/^SCAN (r|records)\b/.test(line), line);
  assert.equal((await call(db, '/ui/api/opened', undefined, 'sync-t')).status, 401);
});

test('the count of a record goes when the record is deleted, here or by an import', async t => {
  const db = fresh(t);
  await load(db, [row(1), row(2), row(3)]);
  await countOpens(db, [{ ref: 1 }, { ref: 2 }, { ref: 3 }]);
  const counted = async () => (await db.prepare('SELECT ref FROM opens ORDER BY ref').all()).results.map(r => r.ref);
  await deleteRecord(db, 't1');
  assert.deepEqual(await counted(), [2, 3]);
  await importRecords(db, { records: [row(2, { deleted: 1 }), row(3)] });
  assert.deepEqual(await counted(), [3]);
});
