import { maskPatterns } from '../../spec/mask.mjs';
import { withoutParticles } from '../../spec/particles.mjs';
import { tokenize } from '../../spec/tokenize.mjs';
import { categorize, notPrivate } from './classify.mjs';
import { clearGuesses, updateGuesses } from './guess.mjs';
import { HttpError, text } from './http.mjs';

export const LIMITS = { id: 64, title: 300, body: 8000, key: 200, tag: 40, tags: 10 };
const RELATED_WORDS = 12;
const RELATED_ROWS = 30;
const PREFIX = { finding: 'f', turn: 't', note: 'n' };
const SELECT = `SELECT r.*, p.key AS project_key FROM records r LEFT JOIN projects p ON p.id = r.project_id`;

export const toRef = row => `${PREFIX[row.kind]}${row.ref}`;

export async function resolveProject(db, key, displayName) {
  await db.prepare('INSERT INTO projects (key, display_name) VALUES (?, ?) ON CONFLICT(key) DO NOTHING')
    .bind(key, displayName || key).run();
  return (await db.prepare('SELECT id FROM projects WHERE key = ?').bind(key).first()).id;
}

export async function projectId(db, key) {
  if (!key) return null;
  const row = await db.prepare('SELECT id FROM projects WHERE key = ?').bind(key).first();
  if (!row) throw new HttpError(404, 'unknown project');
  return row.id;
}

function tagList(tags) {
  if (!Array.isArray(tags)) return [];
  return tags.filter(t => typeof t === 'string').slice(0, LIMITS.tags).map(t => maskPatterns(t.slice(0, LIMITS.body)).slice(0, LIMITS.tag));
}

// A note may come before the first sync of its project, so the project is created here.
const savedProject = (db, key) => (key ? resolveProject(db, text(key, 'project', LIMITS.key), null) : null);

export async function saveMemory(db, args) {
  // Apps connected without the local bridge arrive here directly, so the server masks as well.
  const title = maskPatterns(text(args.title, 'title', LIMITS.title, { required: true }));
  const body = maskPatterns(text(args.body, 'body', LIMITS.body, { required: true }));
  const row = await db.prepare(`INSERT INTO records (kind, project_id, title, body, tags, occurred_at, tok_title, tok_body, category)
    VALUES ('note', ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ref, kind, version`)
    .bind(await savedProject(db, args.project), title, body, JSON.stringify(tagList(args.tags)), Date.now(), tokenize(title), tokenize(body), categorize(title, body))
    .first();
  await updateGuesses(db, { refs: [row.ref] });
  return { ref: toRef(row), version: row.version };
}

export async function getRecords(db, refs) {
  if (!Array.isArray(refs) || !refs.length || refs.length > 10) throw new HttpError(400, 'refs must list 1 to 10 items');
  const ids = refs.map(r => Number(/^[ftn](\d+)$/.exec(r)?.[1] ?? 0));
  const marks = ids.map(() => '?').join(',');
  const { results } = await db.prepare(`${SELECT} WHERE r.deleted = 0 AND r.ref IN (${marks})`).bind(...ids).all();
  return results.filter(row => refs.includes(toRef(row)));
}

export async function updateMemory(db, args) {
  const [row] = await getRecords(db, [args.ref]);
  if (!row || row.kind !== 'note') throw new HttpError(404, 'note not found');
  const title = maskPatterns(text(args.title, 'title', LIMITS.title) ?? row.title);
  const body = maskPatterns(text(args.body, 'body', LIMITS.body) ?? row.body);
  const tags = args.tags ? JSON.stringify(tagList(args.tags)) : row.tags;
  const result = await db.prepare(`UPDATE records SET title = ?, body = ?, tags = ?, tok_title = ?, tok_body = ?, category = ?,
    repo_guess = NULL, repo_guess_source = NULL, version = version + 1, occurred_at = ? WHERE ref = ? AND version = ? AND deleted = 0`)
    .bind(title, body, tags, tokenize(title), tokenize(body), categorize(title, body), Date.now(), row.ref, args.base_version).run();
  if (!result.meta.changes) throw new HttpError(409, `version conflict: current version is ${row.version}`);
  await updateGuesses(db, { refs: [row.ref] });
  return { ref: args.ref,version: args.base_version + 1 };
}

export async function deleteRecord(db, ref) {
  const [row] = await getRecords(db, [ref]);
  if (!row) throw new HttpError(404, 'record not found');
  // Keep only the id so a later sync cannot restore the content.
  const erase = db.prepare(`UPDATE records SET deleted = 1, title = '', body = '', result = NULL, next_steps = NULL,
    tags = '[]', content_hash = NULL, source = NULL, device = NULL, type = NULL, session = NULL, tool = NULL, files = '[]', repo = NULL, category = NULL,
    repo_guess = NULL, repo_guess_source = NULL, tok_title = '', tok_body = '' WHERE ref = ?`).bind(row.ref);
  // The other records of its session lose its vote, and the count of its opens goes with it.
  await db.batch([clearGuesses(db, { refs: [row.ref] }), erase, db.prepare('DELETE FROM opens WHERE ref = ?').bind(row.ref)]);
  if (row.session && row.repo) await updateGuesses(db, { sessions: [row.session] });
  return { ref, deleted: true };
}

// Matches a record that holds any of the words.
const anyOf = words => words.map(w => `"${w.replaceAll('"', '""')}"`).join(' OR ');

export async function searchRecords(db, { query, project, type, limit = 10, include_private: includePrivate }) {
  const words = withoutParticles(tokenize(text(query, 'query', LIMITS.title, { required: true })).split(' ').filter(Boolean));
  if (!words.length) return [];
  const id = await projectId(db, project);
  const size = Math.min(Math.max(Number(limit) || 10, 1), 20);
  const { results } = await db.prepare(`${SELECT} JOIN records_fts f ON f.rowid = r.ref
    WHERE records_fts MATCH ? AND r.deleted = 0 AND (? IS NULL OR r.project_id = ?) AND (? IS NULL OR r.type = ?)
      ${includePrivate === true ? '' : `AND ${notPrivate('r.category')}`}
    ORDER BY bm25(records_fts, 3.0, 1.0), r.occurred_at DESC LIMIT ?`).bind(anyOf(words), id, id, type || null, type || null, size).all();
  return results;
}

// Candidates for the hint at each prompt: records of one project with any of the words in the title. The client makes the final choice.
// It runs at every prompt, so it must match few records. That is why it is apart from the search offered to agents.
export async function relatedRecords(db, { words, project, include_private: includePrivate }) {
  if (!Array.isArray(words) || !words.length || words.length > RELATED_WORDS) throw new HttpError(400, `words must list 1 to ${RELATED_WORDS} items`);
  const match = `{tok_title} : (${anyOf(words.map(word => text(word, 'word', LIMITS.title, { required: true })))})`;
  const key = text(project, 'project', LIMITS.key, { required: true });
  // A project that has not sent anything yet simply has no records.
  const known = await db.prepare('SELECT id FROM projects WHERE key = ?').bind(key).first();
  if (!known) return [];
  // CROSS JOIN fixes the order: starting from the project would read all of its records.
  const { results } = await db.prepare(`SELECT r.ref, r.kind, r.type, r.title, r.session FROM records_fts f CROSS JOIN records r ON r.ref = f.rowid
    WHERE records_fts MATCH ? AND r.deleted = 0 AND r.project_id = ? ${includePrivate === true ? '' : `AND ${notPrivate('r.category')}`}
    ORDER BY bm25(records_fts), r.occurred_at DESC LIMIT ${RELATED_ROWS}`).bind(match, known.id).all();
  return results.map(row => ({ ref: toRef(row), type: row.type, title: row.title, session: row.session }));
}
