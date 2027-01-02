// Read, filter and delete records for the browser viewer. Every route needs MCP_TOKEN or a Cloudflare Access sign-in.
import { tokenize } from '../../spec/tokenize.mjs';
import { categorize, inferRepo, NO_REPO, PRIVATE_CATEGORIES } from './classify.mjs';
import { lastDays } from './days.mjs';
import { cachedGuesses, countRepos, dropGuesses, guessRepos, withGuess } from './guess.mjs';
import { HttpError, json, readJson, text } from './http.mjs';
import { openCount, openStats } from './opens.mjs';
import { deleteRecord, getRecords, toRef } from './store.mjs';

const PAGE = 50;
const CHART_DAYS = 30;
const NEXT_CHARS = 600;
const REINDEX_BATCH = 100;
const REINDEX_CHARS = 2000;
// The name of a missing value. A missing repository is NO_REPO instead, as a repository may really be called '-'.
const NONE = '-';
const FROM = 'FROM records r LEFT JOIN projects p ON p.id = r.project_id';
// A 'resolved' record carries the title of the caution it settles. Grouped first, so that it is read once.
const SETTLED = ` LEFT JOIN (SELECT project_id, title, MAX(occurred_at) AS at FROM records WHERE deleted = 0 AND type = 'resolved' GROUP BY 1, 2) s
  ON r.type = 'caution' AND s.project_id IS r.project_id AND s.title = r.title`;

async function stats(db) {
  const group = async (column, from = 'FROM records r') => (await db.prepare(
    `SELECT COALESCE(${column}, '${NONE}') AS name, COUNT(*) AS count ${from} WHERE r.deleted = 0 GROUP BY 1 ORDER BY 2 DESC LIMIT 100`).all()).results;
  const [stored, guesses, category, kind, type, tool, project] = await Promise.all([
    db.prepare('SELECT repo AS name, COUNT(*) AS count FROM records WHERE deleted = 0 GROUP BY repo').all(), cachedGuesses(db),
    group('r.category'), group('r.kind'), group('r.type'), group('r.tool'), group('p.key', FROM)]);
  // Each guessed record moves from "no repository" to its guess, so the total stays the same.
  const moved = [...guesses.values()].map(guess => ({ name: guess.repo, count: 1 }));
  const repo = countRepos([...stored.results, ...moved, { name: null, count: -guesses.size }]).slice(0, 100);
  const pending = (await db.prepare('SELECT COUNT(*) AS n FROM records WHERE deleted = 0 AND category IS NULL').first()).n;
  const now = Date.now();
  const counts = await db.prepare(`SELECT COUNT(*) AS total,
      SUM(occurred_at >= ?) AS today, SUM(occurred_at >= ?) AS week, MAX(occurred_at) AS latest
    FROM records WHERE deleted = 0`).bind(now - 86400000, now - 7 * 86400000).first();
  return { repo, guessed: guesses.size, category, kind, type, tool, project, pending, private: PRIVATE_CATEGORIES, opened: await openStats(db), counts };
}

// Records per day for the chart, in the viewer's time zone (an IANA name). Empty days are included.
// LEFT JOIN also fixes the join order: each day reads one range of records_by_time.
async function activity(db, query) {
  const { results } = await db.prepare(`SELECT d.value ->> 'day' AS day, COUNT(r.ref) AS count
    FROM json_each(?) d LEFT JOIN records r
      ON r.deleted = 0 AND r.occurred_at >= d.value ->> 'start' AND r.occurred_at < d.value ->> 'end'
    GROUP BY d.key ORDER BY d.key`).bind(JSON.stringify(lastDays(CHART_DAYS, query.get('tz')))).all();
  return { days: results };
}

// Sessions, the latest first. Each is named by its first turn, or its first record if it has no turn.
async function sessions(db, query) {
  const [, at, after] = /^(\d+):(.+)$/s.exec(query.get('before') ?? '') ?? [];
  const cursor = at ? 'HAVING last_at < ? OR (last_at = ? AND session < ?)' : '';
  const { results } = await db.prepare(`SELECT session, COUNT(*) AS count, MIN(occurred_at) AS first_at, MAX(occurred_at) AS last_at,
      json_group_array(DISTINCT tool) AS tools, json_group_array(DISTINCT repo) AS repos
    FROM records WHERE deleted = 0 AND session IS NOT NULL GROUP BY session ${cursor}
    ORDER BY last_at DESC, session DESC LIMIT ${PAGE}`).bind(...(at ? [Number(at), Number(at), after] : [])).all();
  if (!results.length) return { items: [], next: null };
  const ids = results.map(row => row.session);
  const [named, guesses] = await Promise.all([
    db.prepare(`SELECT session, title, category FROM (
      SELECT session, title, category, ROW_NUMBER() OVER (PARTITION BY session ORDER BY kind = 'turn' DESC, occurred_at, ref) AS place
      FROM records WHERE deleted = 0 AND session IN (SELECT value FROM json_each(?))) WHERE place = 1`).bind(JSON.stringify(ids)).all(),
    guessRepos(db, 'sessions', ids)]);
  const added = new Map(ids.map(id => [id, new Set()]));
  for (const { repo, session } of guesses.values()) added.get(session).add(repo);
  const names = new Map(named.results.map(row => [row.session, row]));
  const known = list => JSON.parse(list).filter(Boolean);
  return {
    items: results.map(row => {
      const { title = '', category = null } = names.get(row.session) ?? {};
      const repos = known(row.repos);
      // Repositories that only a guess puts into this session.
      const guessed = [...added.get(row.session)].filter(repo => !repos.includes(repo));
      return { ...row, tools: known(row.tools), repos, guessed_repos: guessed, title, category, private: PRIVATE_CATEGORIES.includes(category) };
    }),
    next: results.length === PAGE ? `${results.at(-1).last_at}:${results.at(-1).session}` : null,
  };
}

// The searches that together select a repository, each a condition and its value. With none chosen, one search without a condition.
// Guessed records are searched apart, so that the stored ones are still read in order from records_by_repo.
function repoSearches(name, guesses) {
  if (!name) return [null];
  const refs = [...guesses].filter(([, guess]) => name === NO_REPO || guess.repo === name).map(([ref]) => ref);
  const listed = '(SELECT value FROM json_each(?))';
  if (name === NO_REPO) return [[`r.repo IS NULL AND r.ref NOT IN ${listed}`, JSON.stringify(refs)]];
  return [['r.repo = ?', name], ...(refs.length ? [[`r.repo IS NULL AND r.ref IN ${listed}`, JSON.stringify(refs)]] : [])];
}

// The filters that also limit which guesses are needed.
function span(query) {
  const days = Number(query.get('days'));
  return { session: query.get('session')?.slice(0, 200), days: [1, 7, 30].includes(days) ? days : null };
}

function filters(query, repo) {
  const where = ['r.deleted = 0'];
  const values = [];
  if (repo) { where.push(repo[0]); values.push(repo[1]); }
  for (const [name, column] of [['category', 'r.category'], ['kind', 'r.kind'], ['type', 'r.type'], ['tool', 'r.tool'], ['project', 'p.key']]) {
    const value = query.get(name);
    if (!value) continue;
    if (value === NONE) { where.push(`${column} IS NULL`); continue; }
    where.push(`${column} = ?`);
    values.push(value.slice(0, 200));
  }
  const { session, days } = span(query);
  if (days) { where.push('r.occurred_at >= ?'); values.push(Date.now() - days * 86400000); }
  if (session) { where.push('r.session = ?'); values.push(session); }
  if (query.get('next_steps') === '1') where.push("r.next_steps <> ''");
  // The cursor carries the ref too: imported records often share a timestamp.
  const [at, ref] = (query.get('before') || '').split(':').map(Number);
  if (query.get('before') && Number.isFinite(at)) { where.push('(r.occurred_at, r.ref) < (?, ?)'); values.push(at, ref || 0); }
  return { where, values };
}

// The FROM and WHERE of a record search, with its values. The repository is a condition from repoSearches.
function search(query, repo) {
  const { where, values } = filters(query, repo);
  let from = FROM;
  if (query.get('unresolved') === '1') {
    from += SETTLED;
    where.push('(s.at IS NULL OR s.at < r.occurred_at)');
  }
  const words = tokenize(text(query.get('q') ?? '', 'q', 300) ?? '').split(' ').filter(Boolean);
  if (words.length) {
    from += ' JOIN records_fts f ON f.rowid = r.ref';
    where.push('records_fts MATCH ?');
    values.push(words.map(w => `"${w.replaceAll('"', '""')}"`).join(' AND '));
  }
  return { from, where: where.join(' AND '), values };
}

// Matches per repository. The chosen repository and the page are left out, so that the other repositories can still be counted.
// A guessed record comes as a row of its own, to be counted under its guess.
async function repoCounts(db, query, guesses) {
  const all = new URLSearchParams(query);
  all.delete('before');
  const { from, where, values } = search(all);
  const { results } = await db.prepare(`SELECT r.repo AS name,
      CASE WHEN r.repo IS NULL AND r.ref IN (SELECT value FROM json_each(?)) THEN r.ref END AS guessed, COUNT(*) AS count
    ${from} WHERE ${where} GROUP BY 1, 2`).bind(JSON.stringify([...guesses.keys()]), ...values).all();
  return countRepos(results.map(row => ({ name: row.name ?? guesses.get(row.guessed)?.repo, count: row.count })));
}

async function list(db, query) {
  const chosen = query.get('repo')?.slice(0, 200);
  const counted = query.get('by_repo') === '1';
  // Filtering and counting need every guess within the session or period. A plain page needs only those of its own records.
  const every = chosen || counted ? await cachedGuesses(db, span(query)) : null;
  // Long text is sent only to the view that shows it.
  const steps = query.get('next_steps') === '1'
    ? `, substr(r.next_steps, 1, ${NEXT_CHARS}) || CASE WHEN length(r.next_steps) > ${NEXT_CHARS} THEN '…' ELSE '' END AS next_steps` : '';
  const pages = await Promise.all(repoSearches(chosen, every).map(async repo => {
    const { from, where, values } = search(query, repo);
    return (await db.prepare(`SELECT r.ref, r.kind, r.type, r.tool, r.repo, r.category, r.title, r.occurred_at, r.device, r.session, p.key AS project${steps}
      ${from} WHERE ${where} ORDER BY r.occurred_at DESC, r.ref DESC LIMIT ${PAGE}`).bind(...values).all()).results;
  }));
  // Each search gives its latest records, so the latest of all are among them.
  const results = pages.flat().sort((a, b) => b.occurred_at - a.occurred_at || b.ref - a.ref).slice(0, PAGE);
  const guesses = every ?? await guessRepos(db, 'refs', results.filter(row => row.repo === null).map(row => row.ref));
  return {
    items: results.map(row => ({ ...withGuess(row, guesses), ref: toRef(row), private: PRIVATE_CATEGORIES.includes(row.category) })),
    next: results.length === PAGE ? `${results.at(-1).occurred_at}:${results.at(-1).ref}` : null,
    ...(counted && { repos: await repoCounts(db, query, every) }),
  };
}

async function detail(db, ref) {
  const [row] = await getRecords(db, [ref]);
  if (!row) throw new HttpError(404, 'record not found');
  const { title, body, result, next_steps, device, tool, type, category, session, occurred_at: at } = row;
  const { repo, repo_guess } = withGuess(row, await guessRepos(db, 'refs', row.repo === null ? [row.ref] : []));
  return { ref, title, body, result, next_steps, device, tool, type, repo, repo_guess, category, session, occurred_at: at, files: JSON.parse(row.files), opened: await openCount(db, row.ref) };
}

// Fills repo and category for records stored before these columns existed, a batch per call.
// One statement per batch: the free plan allows 50 queries and little CPU per request.
async function reindex(db) {
  const { results } = await db.prepare(`SELECT r.ref, r.title, substr(r.body, 1, ${REINDEX_CHARS}) AS body, r.files, p.key AS project ${FROM}
    WHERE r.deleted = 0 AND r.category IS NULL LIMIT ${REINDEX_BATCH}`).all();
  if (!results.length) {
    await shareRepos(db);
    dropGuesses(db);
    return { done: 0 };
  }
  const rows = results.map(row => {
    const files = JSON.parse(row.files);
    return { ref: row.ref, repo: inferRepo(files, row.project), category: categorize(row.title, row.body, files) };
  });
  await db.prepare(`UPDATE records SET repo = j.value ->> 'repo', category = j.value ->> 'category'
    FROM json_each(?) j WHERE records.ref = j.value ->> 'ref'`).bind(JSON.stringify(rows)).run();
  dropGuesses(db);
  return { done: rows.length };
}

// A record without file paths takes the most common repository of its session. Only rows that
// can be filled are written, and each session is ranked once.
export function shareRepos(db, sessions) {
  const only = sessions ? `AND session IN (${sessions.map(() => '?').join(',')})` : '';
  return db.prepare(`UPDATE records SET repo = s.repo FROM (
      SELECT session, repo, ROW_NUMBER() OVER (PARTITION BY session ORDER BY COUNT(*) DESC) AS place
      FROM records WHERE repo IS NOT NULL AND session IS NOT NULL ${only} GROUP BY session, repo) s
    WHERE s.place = 1 AND records.session = s.session AND records.repo IS NULL AND records.deleted = 0`)
    .bind(...(sessions ?? [])).run();
}

export const UI_ROUTES = {
  'GET /ui/api/stats': async (request, db) => json(await stats(db)),
  'GET /ui/api/activity': async (request, db) => json(await activity(db, new URL(request.url).searchParams)),
  'GET /ui/api/sessions': async (request, db) => json(await sessions(db, new URL(request.url).searchParams)),
  'GET /ui/api/records': async (request, db) => json(await list(db, new URL(request.url).searchParams)),
  'GET /ui/api/record': async (request, db) => json(await detail(db, new URL(request.url).searchParams.get('ref') ?? '')),
  'POST /ui/api/delete': async (request, db) => json(await deleteRecord(db, String((await readJson(request)).ref))),
  'POST /ui/api/reindex': async (request, db) => json(await reindex(db)),
};
