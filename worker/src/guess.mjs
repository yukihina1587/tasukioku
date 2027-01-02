// Guesses the repository of records stored without one, for the viewer only. Nothing is written:
// a guess is made again for each answer, and always comes with what it is based on.
import { NO_REPO, PARENTS } from './classify.mjs';

// Parent folders whose children are repositories by name. Below the others, such as workspace, only a known name counts.
const HOLDERS = new Set(['repos', 'repositories', 'repositries']);
// Folders found inside many repositories. At the start of a relative path they say nothing, even if a repository has that name.
const COMMON = new Set(['src', 'lib', 'app', 'apps', 'docs', 'doc', 'test', 'tests', 'scripts', 'public', 'assets', 'dist', 'build', 'bin',
  'config', 'packages', 'server', 'client', 'api', 'core', 'web', 'frontend', 'backend', 'common', 'shared', 'tools', 'plugins', 'modules']);
const ABSOLUTE = /^(?:[\\/~$%]|[a-z][a-z0-9+.-]*:)/i;
// Two of three votes: 1 of 1 and 2 of 3 decide, 1 of 2 and 3 of 5 do not. The query below uses the same rule.
const isClear = (votes, total) => votes * 3 >= total * 2;

// Names as they are stored, also found when only their case differs.
export function knownNames(names) {
  const known = new Map(names.map(name => [name, name]));
  for (const name of names) if (!known.has(name.toLowerCase())) known.set(name.toLowerCase(), name);
  return known;
}

function repoOfPath(file, known) {
  const find = name => known.get(name) ?? known.get(name.toLowerCase());
  // Without the file itself: a file right in a parent folder is not a repository.
  const folders = file.trim().split(/[\\/]+/).slice(0, -1);
  const lower = folders.map(name => name.toLowerCase());
  for (let i = 0; i + 1 < folders.length; i += 1) {
    // .claude/projects holds session data, and one parent folder may hold another.
    if (!PARENTS.has(lower[i]) || lower[i - 1] === '.claude' || PARENTS.has(lower[i + 1])) continue;
    if (folders[i + 1].startsWith('.')) return null;
    const name = find(folders[i + 1]) ?? (HOLDERS.has(lower[i]) ? folders[i + 1] : null);
    if (name) return name;
  }
  if (ABSOLUTE.test(file.trim())) return null;
  const first = folders.find(name => name !== '.' && name !== '..');
  return first && !COMMON.has(first.toLowerCase()) ? find(first) ?? null : null;
}

// The repository most of the paths agree on. A conflict is told apart from having no clue at all.
export function repoFromPaths(files, known) {
  const votes = new Map();
  let total = 0;
  for (const file of files) {
    const name = repoOfPath(file, known);
    if (!name) continue;
    votes.set(name, (votes.get(name) ?? 0) + 1);
    total += 1;
  }
  if (!total) return { repo: null, conflict: false };
  const [name, count] = [...votes].sort((a, b) => b[1] - a[1])[0];
  return isClear(count, total) ? { repo: name, conflict: false } : { repo: null, conflict: true };
}

// Steps from one name to the next in records_by_repo, so it reads about one row per repository, not per record.
async function storedRepos(db) {
  const { results } = await db.prepare(`WITH RECURSIVE names(name) AS (
      SELECT (SELECT repo FROM records WHERE deleted = 0 AND repo > '' ORDER BY repo LIMIT 1)
      UNION ALL
      SELECT (SELECT repo FROM records WHERE deleted = 0 AND repo > names.name ORDER BY repo LIMIT 1) FROM names WHERE names.name IS NOT NULL)
    SELECT name FROM names WHERE name IS NOT NULL`).all();
  return results.map(row => row.name);
}

const SCOPES = {
  refs: 'AND ref IN (SELECT value FROM json_each(?))',
  // The majority of a session is already among its repositories, so only paths can name another one.
  sessions: "AND session IN (SELECT value FROM json_each(?)) AND files <> '[]'",
};

// Guesses as ref => { repo, from, session }, where from is 'path' or 'session'. Without a scope, for every record
// that lacks a repository. A scope reads less but never guesses differently, so a page and the counts agree.
// The + keeps a condition off the index: the given records, or the records of a session, are the shorter way in.
export async function guessRepos(db, scope, values = []) {
  if (scope && !values.length) return new Map();
  const off = scope ? '+' : '';
  const { results } = await db.prepare(`WITH loose AS (
      SELECT ref, session, files FROM records
      WHERE ${off}deleted = 0 AND ${off}repo IS NULL AND (session IS NOT NULL OR files <> '[]') ${scope ? SCOPES[scope] : ''}),
    counted AS (
      SELECT session, repo, COUNT(*) AS votes FROM records
      WHERE session IN (SELECT session FROM loose) AND +deleted = 0 AND +repo IS NOT NULL GROUP BY session, repo),
    chosen AS (
      SELECT session, repo FROM (SELECT session, repo, votes, SUM(votes) OVER (PARTITION BY session) AS total FROM counted)
      WHERE votes * 3 >= total * 2)
    SELECT l.ref, l.session, l.files, c.repo AS session_repo FROM loose l LEFT JOIN chosen c ON c.session = l.session
    WHERE l.files <> '[]' OR c.repo IS NOT NULL`).bind(...(scope ? [JSON.stringify(values)] : [])).all();
  const known = knownNames(results.some(row => row.files !== '[]') ? await storedRepos(db) : []);
  const guesses = new Map();
  for (const { ref, session, files, session_repo: shared } of results) {
    const { repo, conflict } = repoFromPaths(JSON.parse(files), known);
    if (repo) guesses.set(ref, { repo, from: 'path', session });
    // Files that point to several repositories are not overruled by the session.
    else if (!conflict && shared) guesses.set(ref, { repo: shared, from: 'session', session });
  }
  return guesses;
}

// A row with its guess filled in. repo_guess marks it as one.
export function withGuess(row, guesses) {
  const guess = row.repo === null ? guesses.get(row.ref) : null;
  return guess ? { ...row, repo: guess.repo, repo_guess: guess.from } : row;
}

// Adds up rows of { name, count } per repository, the largest first. A missing name is NO_REPO.
export function countRepos(rows) {
  const counts = new Map();
  for (const { name, count } of rows) counts.set(name ?? NO_REPO, (counts.get(name ?? NO_REPO) ?? 0) + count);
  return [...counts].filter(([, count]) => count > 0).map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
}
