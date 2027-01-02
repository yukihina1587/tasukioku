// Copying records between servers (this PC and Cloudflare). Running it again changes nothing.
import { tokenize } from '../../spec/tokenize.mjs';
import { clearGuesses, updateGuesses, votedSessions } from './guess.mjs';
import { HttpError, text } from './http.mjs';
import { LIMITS } from './store.mjs';

export const PAGE = 20;
// Tokenizing costs CPU time, so the text in one page is bounded like a sync batch.
const PAGE_CHARS = 10000;
const MAX_TEXT = 30000;
const KINDS = ['finding', 'turn', 'note'];
const COLUMNS = ['ext_id', 'kind', 'project_id', 'title', 'body', 'result', 'next_steps', 'tags', 'source', 'device', 'type', 'session', 'tool',
  'files', 'content_hash', 'occurred_at', 'version', 'deleted', 'repo', 'category', 'tok_title', 'tok_body'];

export async function exportRecords(db, after) {
  // Notes saved by a tool have no id of their own; one is given so a second copy is recognised.
  await db.prepare("UPDATE records SET ext_id = lower(hex(randomblob(16))) WHERE kind = 'note' AND ext_id IS NULL").run();
  const { results } = await db.prepare(`SELECT r.*, p.key AS project FROM records r LEFT JOIN projects p ON p.id = r.project_id
    WHERE r.ref > ? ORDER BY r.ref LIMIT ${PAGE}`).bind(Number(after) || 0).all();
  const records = [];
  let chars = 0;
  // Guesses are left out, as the receiving server makes its own from the repositories it knows.
  for (const { ref, project_id, tok_title, tok_body, repo_guess, repo_guess_source, ...row } of results) {
    chars += row.body.length;
    if (records.length && chars > PAGE_CHARS) break;
    records.push(row);
  }
  const more = records.length < results.length || results.length === PAGE;
  return { records, next: records.length && more ? results[records.length - 1].ref : null };
}

const list = value => {
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed.filter(v => typeof v === 'string') : []; }
  catch { return []; }
};

function clean(record) {
  if (!KINDS.includes(record?.kind)) throw new HttpError(400, 'unknown kind');
  if (!Number.isInteger(record.occurred_at) || record.occurred_at < 0) throw new HttpError(400, 'occurred_at must be epoch milliseconds');
  const field = (name, max = MAX_TEXT) => text(record[name], name, max);
  const deleted = record.deleted ? 1 : 0;
  const files = deleted ? [] : list(record.files);
  const title = field('title', LIMITS.title) ?? '';
  const body = field('body') ?? '';
  return {
    ext_id: text(record.ext_id, 'ext_id', LIMITS.id, { required: true }), kind: record.kind, title, body,
    result: field('result'), next_steps: field('next_steps'), tags: JSON.stringify(list(record.tags)),
    source: field('source', 40), device: field('device', 100), type: field('type', LIMITS.tag), session: field('session', LIMITS.id),
    tool: field('tool', LIMITS.tag), files: JSON.stringify(files), content_hash: field('content_hash', LIMITS.id),
    occurred_at: record.occurred_at, version: Number.isInteger(record.version) ? record.version : 1, deleted,
    repo: field('repo', LIMITS.key), category: field('category', LIMITS.tag),
    tok_title: tokenize(title), tok_body: tokenize([body, ...files].join('\n')),
  };
}

// Two queries however many projects there are: the free plan allows 50 per request.
async function projectIds(db, keys) {
  if (!keys.length) return new Map();
  const json = JSON.stringify(keys);
  await db.prepare('INSERT INTO projects (key, display_name) SELECT value, value FROM json_each(?) WHERE true ON CONFLICT(key) DO NOTHING').bind(json).run();
  const { results } = await db.prepare('SELECT id, key FROM projects WHERE key IN (SELECT value FROM json_each(?))').bind(json).all();
  return new Map(results.map(row => [row.key, row.id]));
}

export async function importRecords(db, payload) {
  const items = Array.isArray(payload.records) ? payload.records : [];
  if (items.length > PAGE) throw new HttpError(413, `at most ${PAGE} records per request`);
  const rows = items.map(item => ({ row: clean(item), project: text(item.project, 'project', LIMITS.key) }));
  const projects = await projectIds(db, [...new Set(rows.map(r => r.project).filter(Boolean))]);
  const updates = COLUMNS.filter(c => c !== 'ext_id' && c !== 'kind').map(c => `${c} = excluded.${c}`).join(', ');
  // A deletion always wins; otherwise the newer copy does, and nothing revives a deleted record.
  const insert = db.prepare(`INSERT INTO records (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})
    ON CONFLICT(kind, ext_id) DO UPDATE SET ${updates}, repo_guess = NULL, repo_guess_source = NULL
    WHERE records.deleted = 0 AND (excluded.deleted = 1 OR excluded.occurred_at > records.occurred_at)`);
  if (rows.length) {
    const extIds = rows.map(({ row }) => row.ext_id);
    const voted = votedSessions(rows.map(({ row }) => row));
    // A replaced record may leave another session, which loses its vote.
    const { results: replaced } = await db.prepare('SELECT session, repo FROM records WHERE ext_id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(extIds)).all();
    const writes = rows.map(({ row, project }) => insert.bind(...COLUMNS.map(c => (c === 'project_id' ? projects.get(project) ?? null : row[c]))));
    // As in deleteRecord, the count of a deleted record goes with it.
    const deleted = rows.filter(({ row }) => row.deleted).map(({ row }) => row.ext_id);
    if (deleted.length) {
      writes.push(db.prepare(`DELETE FROM opens WHERE ref IN (
        SELECT ref FROM records WHERE ext_id IN (SELECT value FROM json_each(?)) AND +deleted = 1)`).bind(JSON.stringify(deleted)));
    }
    await db.batch([clearGuesses(db, { extIds, sessions: voted }), ...writes]);
    await updateGuesses(db, { extIds, sessions: [...new Set([...voted, ...votedSessions(replaced)])] });
  }
  return { received: rows.length };
}
