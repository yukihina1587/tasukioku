// Read, filter and delete records for the browser viewer. Every route needs MCP_TOKEN.
import { tokenize } from '../../spec/tokenize.mjs';
import { categorize, inferRepo, NO_REPO, PRIVATE_CATEGORIES } from './classify.mjs';
import { lastDays } from './days.mjs';
import { clearGuesses, countNames, fillGuesses, reguess, votedSessions, withGuess } from './guess.mjs';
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
const GROUP_NAMES = 100;
const FROM = 'FROM records r LEFT JOIN projects p ON p.id = r.project_id';
// A 'resolved' record carries the title of the caution it settles. Grouped first, so that it is read once.
const SETTLED = ` LEFT JOIN (SELECT project_id, title, MAX(occurred_at) AS at FROM records WHERE deleted = 0 AND type = 'resolved' GROUP BY 1, 2) s
  ON r.type = 'caution' AND s.project_id IS r.project_id AND s.title = r.title`;

// Every record is read once, for its combination of values. The counts per name are added up from those.
async function stats(db) {
  const now = Date.now();
  const [{ results: rows }, projects, recent, opened] = await Promise.all([
    // An index on deleted would find every record anyway, and then read each one from the table as well.
    db.prepare(`SELECT project_id, kind, type, tool, category, repo, repo_guess, COUNT(*) AS n
      FROM records NOT INDEXED WHERE deleted = 0 GROUP BY 1, 2, 3, 4, 5, 6, 7`).all(),
    db.prepare('SELECT id, key FROM projects').all(),
    // Reads the last week only, and one more row for the latest.
    db.prepare(`SELECT COALESCE(SUM(occurred_at >= ?), 0) AS today, COUNT(*) AS week,
        (SELECT occurred_at FROM records INDEXED BY records_by_time WHERE deleted = 0 ORDER BY occurred_at DESC LIMIT 1) AS latest
      FROM records INDEXED BY records_by_time WHERE deleted = 0 AND occurred_at >= ?`).bind(now - 86400000, now - 7 * 86400000).first(),
    openStats(db)]);
  const keys = new Map(projects.results.map(row => [row.id, row.key]));
  const by = (nameOf, missing) => countNames(rows.map(row => ({ name: nameOf(row), count: row.n })), missing).slice(0, GROUP_NAMES);
  const sum = matches => rows.reduce((total, row) => total + (matches(row) ? row.n : 0), 0);
  return {
    // A guess of '' means that none was found.
    repo: by(row => row.repo ?? (row.repo_guess || null)),
    guessed: sum(row => row.repo === null && row.repo_guess),
    category: by(row => row.category, NONE),
    kind: by(row => row.kind, NONE),
    type: by(row => row.type, NONE),
    tool: by(row => row.tool, NONE),
    project: by(row => keys.get(row.project_id), NONE),
    pending: sum(row => row.category === null),
    unguessed: sum(row => row.repo === null && row.repo_guess === null),
    private: PRIVATE_CATEGORIES,
    opened,
    counts: { total: sum(() => true), ...recent },
  };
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
      json_group_array(DISTINCT tool) AS tools, json_group_array(DISTINCT repo) AS repos,
      json_group_array(DISTINCT CASE WHEN repo IS NULL THEN repo_guess END) AS guesses
    FROM records WHERE deleted = 0 AND session IS NOT NULL GROUP BY session ${cursor}
    ORDER BY last_at DESC, session DESC LIMIT ${PAGE}`).bind(...(at ? [Number(at), Number(at), after] : [])).all();
  if (!results.length) return { items: [], next: null };
  const ids = results.map(row => row.session);
  const named = await db.prepare(`SELECT session, title, category FROM (
      SELECT session, title, category, ROW_NUMBER() OVER (PARTITION BY session ORDER BY kind = 'turn' DESC, occurred_at, ref) AS place
      FROM records WHERE deleted = 0 AND session IN (SELECT value FROM json_each(?))) WHERE place = 1`).bind(JSON.stringify(ids)).all();
  const names = new Map(named.results.map(row => [row.session, row]));
  const known = list => JSON.parse(list).filter(Boolean);
  return {
    items: results.map(({ guesses, ...row }) => {
      const { title = '', category = null } = names.get(row.session) ?? {};
      const repos = known(row.repos);
      // Repositories that only a guess puts into this session.
      const guessed = known(guesses).filter(repo => !repos.includes(repo));
      return { ...row, tools: known(row.tools), repos, guessed_repos: guessed, title, category, private: PRIVATE_CATEGORIES.includes(category) };
    }),
    next: results.length === PAGE ? `${results.at(-1).last_at}:${results.at(-1).session}` : null,
  };
}

// The searches that together select a repository, each a condition, its value and its index. With none chosen, one search without a condition.
// Guessed records are searched apart, so that each search reads its page in order from its own index.
function repoSearches(name) {
  if (!name) return [null];
  const guessed = value => ["r.repo IS NULL AND COALESCE(r.repo_guess, '') = ?", value, 'records_by_guess'];
  // Records not guessed yet are listed with those without a guess.
  return name === NO_REPO ? [guessed('')] : [['r.repo = ?', name, 'records_by_repo'], guessed(name)];
}

function filters(query, repo) {
  const session = query.get('session')?.slice(0, 200);
  // The + leaves records_by_session as the way in. The other indexes would read every record of a repository, or all of them.
  const where = [session ? '+r.deleted = 0' : 'r.deleted = 0'];
  const values = [];
  if (repo) { where.push(repo[0]); values.push(repo[1]); }
  for (const [name, column] of [['category', 'r.category'], ['kind', 'r.kind'], ['type', 'r.type'], ['tool', 'r.tool'], ['project', 'p.key']]) {
    const value = query.get(name);
    if (!value) continue;
    if (value === NONE) { where.push(`${column} IS NULL`); continue; }
    where.push(`${column} = ?`);
    values.push(value.slice(0, 200));
  }
  const days = Number(query.get('days'));
  if ([1, 7, 30].includes(days)) { where.push('r.occurred_at >= ?'); values.push(Date.now() - days * 86400000); }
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
  const words = tokenize(text(query.get('q') ?? '', 'q', 300) ?? '').split(' ').filter(Boolean);
  // Named, as SQLite may otherwise take records_by_time and read every record to find a rare repository.
  // A text search and a session are shorter ways in.
  let from = repo && !words.length && !query.get('session') ? FROM.replace('records r', `records r INDEXED BY ${repo[2]}`) : FROM;
  if (query.get('unresolved') === '1') {
    from += SETTLED;
    where.push('(s.at IS NULL OR s.at < r.occurred_at)');
  }
  if (words.length) {
    from += ' JOIN records_fts f ON f.rowid = r.ref';
    where.push('records_fts MATCH ?');
    values.push(words.map(w => `"${w.replaceAll('"', '""')}"`).join(' AND '));
  }
  return { from, where: where.join(' AND '), values };
}

// Matches per repository. The chosen repository and the page are left out, so that the other repositories can still be counted.
async function repoCounts(db, query) {
  const all = new URLSearchParams(query);
  all.delete('before');
  const { from, where, values } = search(all);
  const { results } = await db.prepare(`SELECT COALESCE(r.repo, NULLIF(r.repo_guess, '')) AS name, COUNT(*) AS count
    ${from} WHERE ${where} GROUP BY 1`).bind(...values).all();
  return countNames(results);
}

async function list(db, query) {
  const chosen = query.get('repo')?.slice(0, 200);
  const counted = query.get('by_repo') === '1';
  // Long text is sent only to the view that shows it.
  const steps = query.get('next_steps') === '1'
    ? `, substr(r.next_steps, 1, ${NEXT_CHARS}) || CASE WHEN length(r.next_steps) > ${NEXT_CHARS} THEN '…' ELSE '' END AS next_steps` : '';
  const pages = await Promise.all(repoSearches(chosen).map(async repo => {
    const { from, where, values } = search(query, repo);
    return (await db.prepare(`SELECT r.ref, r.kind, r.type, r.tool, r.repo, r.repo_guess, r.repo_guess_source, r.category, r.title, r.occurred_at, r.device, r.session, p.key AS project${steps}
      ${from} WHERE ${where} ORDER BY r.occurred_at DESC, r.ref DESC LIMIT ${PAGE}`).bind(...values).all()).results;
  }));
  // Each search gives its latest records, so the latest of all are among them.
  const results = pages.flat().sort((a, b) => b.occurred_at - a.occurred_at || b.ref - a.ref).slice(0, PAGE);
  return {
    items: results.map(row => ({ ...withGuess(row), ref: toRef(row), private: PRIVATE_CATEGORIES.includes(row.category) })),
    next: results.length === PAGE ? `${results.at(-1).occurred_at}:${results.at(-1).ref}` : null,
    ...(counted && { repos: await repoCounts(db, query) }),
  };
}

async function detail(db, ref) {
  const [row] = await getRecords(db, [ref]);
  if (!row) throw new HttpError(404, 'record not found');
  const { title, body, result, next_steps, device, tool, type, category, session, occurred_at: at } = row;
  const { repo, repo_guess } = withGuess(row);
  return { ref, title, body, result, next_steps, device, tool, type, repo, repo_guess, category, session, occurred_at: at, files: JSON.parse(row.files), opened: await openCount(db, row.ref) };
}

// Fills repo and category, and then the guesses, for records stored before these columns existed, a batch per call.
// Classified first, as a guess may not use the title of a private record.
// Few statements per call: the free plan allows 50 queries and little CPU per request. They are stored together, as a
// classified record is not found again: after a failure the next call must still find everything left to do.
async function reindex(db) {
  const { results } = await db.prepare(`SELECT r.ref, r.session, r.title, substr(r.body, 1, ${REINDEX_CHARS}) AS body, r.files, p.key AS project ${FROM}
    WHERE r.deleted = 0 AND r.category IS NULL LIMIT ${REINDEX_BATCH}`).all();
  if (!results.length) {
    const guessed = await fillGuesses(db, REINDEX_BATCH);
    return { done: guessed, guessed };
  }
  const rows = results.map(row => {
    const files = JSON.parse(row.files);
    return { ref: row.ref, session: row.session, repo: inferRepo(files, row.project), category: categorize(row.title, row.body, files) };
  });
  // A record that another request has classified or deleted in the meantime is left as it is.
  const classify = db.prepare(`UPDATE records SET repo = j.value ->> 'repo', category = j.value ->> 'category',
      repo_guess = NULL, repo_guess_source = NULL
    FROM json_each(?) j WHERE records.ref = j.value ->> 'ref' AND +records.deleted = 0 AND +records.category IS NULL`).bind(JSON.stringify(rows));
  const sessions = [...new Set(rows.map(row => row.session).filter(Boolean))];
  await db.batch([clearGuesses(db, { refs: rows.map(row => row.ref), sessions: votedSessions(rows) }), classify, shareRepos(db, sessions)]);
  return { done: rows.length, guessed: 0 };
}

// Goes through the guesses again, a batch per call, as repositories that became known later may change them.
async function reguessBatch(db, { after }) {
  return reguess(db, Number.isInteger(after) && after > 0 ? after : 0, REINDEX_BATCH);
}

// A statement that gives the records without file paths the most common repository of their session, to be put last in the
// batch of a write. Only rows that can be filled are written, and each session is ranked once.
// What it stores is not worked out again, so a session waits while any of its records is unclassified, as their
// repositories are not known yet. The reindex() call that classifies the last of them shares for the whole session.
// The + leaves records_by_session as the way in.
export function shareRepos(db, sessions) {
  return db.prepare(`WITH wanted AS (SELECT value AS session FROM json_each(?))
    UPDATE records SET repo = s.repo, repo_guess = NULL, repo_guess_source = NULL FROM (
      SELECT session, repo, ROW_NUMBER() OVER (PARTITION BY session ORDER BY COUNT(*) DESC) AS place
      FROM records WHERE +repo IS NOT NULL AND session IN (SELECT session FROM wanted) AND session NOT IN (
        SELECT session FROM records WHERE session IN (SELECT session FROM wanted) AND +category IS NULL AND +deleted = 0)
      GROUP BY session, repo) s
    WHERE s.place = 1 AND records.session = s.session AND +records.repo IS NULL AND +records.deleted = 0`)
    .bind(JSON.stringify(sessions));
}

export const UI_ROUTES = {
  'GET /ui/api/stats': async (request, db) => json(await stats(db)),
  // For the stats command, which needs none of the counts above.
  'GET /ui/api/opened': async (request, db) => json({ opened: await openStats(db) }),
  'GET /ui/api/activity': async (request, db) => json(await activity(db, new URL(request.url).searchParams)),
  'GET /ui/api/sessions': async (request, db) => json(await sessions(db, new URL(request.url).searchParams)),
  'GET /ui/api/records': async (request, db) => json(await list(db, new URL(request.url).searchParams)),
  'GET /ui/api/record': async (request, db) => json(await detail(db, new URL(request.url).searchParams.get('ref') ?? '')),
  'POST /ui/api/delete': async (request, db) => json(await deleteRecord(db, String((await readJson(request)).ref))),
  'POST /ui/api/reindex': async (request, db) => json(await reindex(db)),
  'POST /ui/api/reguess': async (request, db) => json(await reguessBatch(db, await readJson(request))),
};
