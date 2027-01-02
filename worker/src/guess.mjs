// Guesses the repository of records stored without one, for the viewer only. A guess is made when a record is written and
// kept in columns of its own (repo_guess, repo_guess_source), never in repo. The viewer only reads those columns.
//
// A guess depends on more than its record, and a write must not read every record to get that:
// - The known repositories come from records_by_repo, about one row read per repository.
// - The votes of a session come from the records of that session. A write that may change them guesses again for
//   the other records of the session too. Their guesses are cleared in the batch of that write (clearGuesses), so that
//   none from former votes stays if guessing fails.
// - A repository that becomes known later does not change older guesses. reguess() goes through them again, on request only.
// Records from before these columns, and those whose guessing failed, hold NULL (not guessed yet) until fillGuesses()
// reaches them, also on request only.
// '' means that a guess was tried and none was found, so that those records are not tried again and again.
import { NO_REPO, notPrivate, PARENTS } from './classify.mjs';

// Parent folders whose children are repositories by name. Below the others, such as workspace, only a known name counts.
const HOLDERS = new Set(['repos', 'repositories', 'repositries']);
// Folders found inside many repositories. At the start of a relative path they say nothing, even if a repository has that name.
const COMMON = new Set(['src', 'lib', 'app', 'apps', 'docs', 'doc', 'test', 'tests', 'scripts', 'public', 'assets', 'dist', 'build', 'bin',
  'config', 'packages', 'server', 'client', 'api', 'core', 'web', 'frontend', 'backend', 'common', 'shared', 'tools', 'plugins', 'modules']);
// Names that are also everyday words in a title, so that they do not say which repository it is about.
const GENERIC = new Set([...COMMON, ...PARENTS, 'android', 'windows', 'linux', 'memo', 'memos', 'note', 'notes', 'blog', 'demo', 'sample', 'samples',
  'example', 'examples', 'template', 'templates', 'sandbox', 'playground', 'project', 'repo', 'repository', 'website', 'site', 'home', 'main',
  'data', 'database', 'design', 'github', 'settings', 'setup', 'skills', 'agent', 'agents', 'claude', 'codex', 'worker', 'viewer', 'dashboard']);
const TITLE_NAME_MIN = 4;
// This product can be named in a title before any record is stored with it as the repository.
const BUILT_IN = ['tasukioku'];
// Other spellings and earlier names. One counts only if the name it stands for is known, and not if it is a stored repository itself.
const ALIASES = [['tasukiroku', 'tasukioku'], ['tasuki-memory', 'tasukioku'], ['claude-mem', 'shared-memory']];
const ABSOLUTE = /^(?:[\\/~$%]|[a-z][a-z0-9+.-]*:)/i;
// Two of three votes: 1 of 1 and 2 of 3 decide, 1 of 2 and 3 of 5 do not. The query below uses the same rule.
const isClear = (votes, total) => votes * 3 >= total * 2;
// A path into a folder that is not a known repository. It counts in the total, but not for any repository.
const UNKNOWN = Symbol('unknown folder');

// Names as they are stored, also found when only their case differs.
export function knownNames(names) {
  const known = new Map(names.map(name => [name, name]));
  for (const name of names) if (!known.has(name.toLowerCase())) known.set(name.toLowerCase(), name);
  return known;
}

// The repository a path points to, UNKNOWN if it points to some other folder, or null if it says nothing.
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
  if (PARENTS.has(lower.at(-1))) return null;
  if (ABSOLUTE.test(file.trim())) {
    // The first part is only the root, such as 'C:', '~' or nothing. Settings and session data, such as ~/.claude, are no repository.
    return folders.length > 1 && !folders.some(name => name.startsWith('.')) ? UNKNOWN : null;
  }
  const first = folders.find(name => name !== '.' && name !== '..');
  if (!first || COMMON.has(first.toLowerCase())) return null;
  // Folders such as .github are found inside many repositories too.
  return find(first) ?? (first.startsWith('.') ? null : UNKNOWN);
}

// The repository most of the paths agree on. A conflict, also with unknown folders, is told apart from having no clue at all.
export function repoFromPaths(files, known) {
  const votes = new Map();
  let total = 0;
  for (const file of files) {
    const name = repoOfPath(file, known);
    if (!name) continue;
    total += 1;
    if (name !== UNKNOWN) votes.set(name, (votes.get(name) ?? 0) + 1);
  }
  if (!total) return { repo: null, conflict: false };
  const [name, count] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  return isClear(count, total) ? { repo: name, conflict: false } : { repo: null, conflict: true };
}

// Settings folders, everyday words, and names that are short or have no letters, such as a year, are not looked for in titles.
const isDistinctive = name => name.length >= TITLE_NAME_MIN && !name.startsWith('.') && !GENERIC.has(name) && /\p{L}/u.test(name);

// Makes a function that gives the one repository a title names, or null if it names none or several.
export function titleGuesser(names) {
  const known = knownNames(names);
  // Stored names that differ only in case cannot be told apart in a title. They stay as targets without a repository,
  // so that no alias takes their place.
  const ambiguous = new Set(names.filter(name => known.get(name.toLowerCase()) !== name).map(name => name.toLowerCase()));
  const targets = new Map();
  for (const name of [...names, ...BUILT_IN]) {
    const lower = name.toLowerCase();
    if (isDistinctive(lower)) targets.set(lower, ambiguous.has(lower) ? null : known.get(lower) ?? name);
  }
  for (const [alias, name] of ALIASES) if (!targets.has(alias) && targets.has(name)) targets.set(alias, targets.get(name));
  // The longest first. A name inside a longer one, such as alpha in alpha-tools, does not count, but Japanese may follow without a space.
  // A dot between such characters joins them too, as in next.js, but one that ends a sentence does not.
  const choices = [...targets.keys()].sort((a, b) => b.length - a.length).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(?<![a-z0-9_-]|[a-z0-9_-]\\.)(?:${choices.join('|')})(?!\\.?[a-z0-9_-])`, 'g');
  return title => {
    const found = new Set(Array.from(title.toLowerCase().matchAll(pattern), ([name]) => targets.get(name)));
    found.delete(null);
    return found.size === 1 ? [...found][0] : null;
  };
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

// Guesses for the records that the rest of the FROM clause selects, which must all lack a repository, and stores what has changed.
// The + keeps a condition off the index: the records of a session are the shorter way in.
// The viewer holds back the titles of private records, so they are not used: a guess would tell what such a title says.
// Another request may write between the read and the update here, and its guess is the newer one. So a record is skipped if
// it is no longer as it was read: every write of its title, files or session changes version or occurred_at, classifying it
// changes category, and a change of votes clears the guess. These are compared, as the texts could be too long to send back.
// Gives the refs it went through, in no particular order.
async function guessAndStore(db, selection, values) {
  const { results } = await db.prepare(`WITH loose AS (
      SELECT ref, version, occurred_at, category, session, files, repo_guess, repo_guess_source,
        CASE WHEN ${notPrivate('category')} THEN title ELSE '' END AS title
      FROM records ${selection}),
    counted AS (
      SELECT session, repo, COUNT(*) AS votes FROM records
      WHERE session IN (SELECT session FROM loose) AND +deleted = 0 AND +repo IS NOT NULL GROUP BY session, repo),
    chosen AS (
      SELECT session, repo FROM (SELECT session, repo, votes, SUM(votes) OVER (PARTITION BY session) AS total FROM counted)
      WHERE votes * 3 >= total * 2)
    SELECT l.*, c.repo AS session_repo FROM loose l LEFT JOIN chosen c ON c.session = l.session`).bind(...values).all();
  if (!results.length) return [];
  const names = await storedRepos(db);
  const known = knownNames(names);
  const fromTitle = titleGuesser(names);
  const guess = ({ files, title, session_repo: shared }) => {
    const { repo, conflict } = repoFromPaths(JSON.parse(files), known);
    // Files that point to several repositories, or to unknown folders, are not overruled by the session or the title.
    if (conflict) return null;
    if (repo) return { repo, from: 'path' };
    if (shared) return { repo: shared, from: 'session' };
    const named = fromTitle(title);
    return named ? { repo: named, from: 'title' } : null;
  };
  const changed = results.map(row => ({ row, ...(guess(row) ?? { repo: '', from: null }) }))
    .filter(({ row, repo, from }) => row.repo_guess !== repo || row.repo_guess_source !== from)
    .map(({ row, repo, from }) => ({ ref: row.ref, version: row.version, at: row.occurred_at, category: row.category,
      old_repo: row.repo_guess, old_from: row.repo_guess_source, repo, from }));
  // One statement, as the free plan limits the queries per request.
  if (changed.length) {
    await db.prepare(`UPDATE records SET repo_guess = j.value ->> 'repo', repo_guess_source = j.value ->> 'from'
      FROM json_each(?) j WHERE records.ref = j.value ->> 'ref' AND +records.deleted = 0 AND +records.repo IS NULL
        AND +records.version = j.value ->> 'version' AND +records.occurred_at = j.value ->> 'at' AND +records.category IS j.value ->> 'category'
        AND +records.repo_guess IS j.value ->> 'old_repo' AND +records.repo_guess_source IS j.value ->> 'old_from'`).bind(JSON.stringify(changed)).run();
  }
  return results.map(row => row.ref);
}

// A statement that clears the guesses a write may make wrong, to be put first in the batch of that write. Takes the records
// about to be written, which may take their vote away from the session they are stored in, and the sessions that get a vote.
// A guess from paths does not depend on votes and is kept.
export function clearGuesses(db, { refs = [], extIds = [], sessions = [] }) {
  return db.prepare(`UPDATE records SET repo_guess = NULL, repo_guess_source = NULL
    WHERE +deleted = 0 AND +repo IS NULL AND +repo_guess IS NOT NULL AND +repo_guess_source IS NOT 'path' AND session IN (
      SELECT value FROM json_each(?)
      UNION SELECT session FROM records WHERE ref IN (SELECT value FROM json_each(?)) AND +repo IS NOT NULL
      UNION SELECT session FROM records WHERE ext_id IN (SELECT value FROM json_each(?)) AND +repo IS NOT NULL)`)
    .bind(...[sessions, refs, extIds].map(list => JSON.stringify(list)));
}

// The sessions these records vote in, each once: only a record with a repository has a vote.
export const votedSessions = rows => [...new Set(rows.filter(row => row.repo && row.session).map(row => row.session))];

// To be called after every write, with the written records and the sessions whose votes may have changed.
// The records are stored by then, so a failure here must not make the caller write them again. The write has set their
// guess to NULL, and clearGuesses() those of the other records in these sessions, so fillGuesses() makes up for it.
export async function updateGuesses(db, { refs = [], extIds = [], sessions = [] }) {
  try {
    await guessAndStore(db, `WHERE +deleted = 0 AND +repo IS NULL AND ref IN (
        SELECT value FROM json_each(?)
        UNION SELECT ref FROM records WHERE ext_id IN (SELECT value FROM json_each(?))
        UNION SELECT ref FROM records WHERE session IN (SELECT value FROM json_each(?)))`, [refs, extIds, sessions].map(list => JSON.stringify(list)));
  } catch (error) {
    console.error(error);
  }
}

// Guesses for up to this many records that have none yet, the latest first. Gives their number.
export async function fillGuesses(db, limit) {
  const refs = await guessAndStore(db, `INDEXED BY records_pending_guess
    WHERE deleted = 0 AND repo IS NULL AND repo_guess IS NULL ORDER BY ref DESC LIMIT ?`, [limit]);
  return refs.length;
}

// Guesses again for up to this many records after the given ref, with the repositories known by now.
// next is the ref to continue after, or null at the end.
export async function reguess(db, after, limit) {
  const refs = await guessAndStore(db, 'WHERE ref > ? AND +deleted = 0 AND +repo IS NULL ORDER BY ref LIMIT ?', [after, limit]);
  return { done: refs.length, next: refs.length === limit ? Math.max(...refs) : null };
}

// A row as the viewer gets it: with a guess in place of a missing repository, and repo_guess telling what it is based on.
export function withGuess({ repo_guess: guess, repo_guess_source: from, ...row }) {
  return row.repo === null && guess ? { ...row, repo: guess, repo_guess: from } : row;
}

// Adds up rows of { name, count } per name, the largest first. Without another word for it, a missing name is NO_REPO.
export function countNames(rows, missing = NO_REPO) {
  const counts = new Map();
  for (const { name, count } of rows) counts.set(name ?? missing, (counts.get(name ?? missing) ?? 0) + count);
  return [...counts].filter(([, count]) => count > 0).map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
}
