import { categorize, inferRepo } from './classify.mjs';
import { clearGuesses, updateGuesses, votedSessions } from './guess.mjs';
import { shareRepos } from './ui.mjs';
import { tokenize } from '../../spec/tokenize.mjs';
import { HttpError, text } from './http.mjs';
import { LIMITS } from './store.mjs';

// The D1 free plan limits queries per request: one lookup plus one write per item.
export const MAX_ITEMS = 20;
// Tokenizing costs CPU time, so the text in one batch is bounded too.
export const MAX_BATCH_CHARS = 48000;
const MAX_FILES = 20;
const MAX_PATH = 200;
const CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

// File names are optional detail: too many or too long ones are cut rather than failing the record.
const fileList = files => (Array.isArray(files) ? files : []).filter(f => typeof f === 'string' && f)
  .slice(0, MAX_FILES).map(f => f.slice(-MAX_PATH));

function toRecord(kind, item) {
  const id = text(item?.id, 'id', LIMITS.id, { required: true });
  const hash = text(item.content_hash, 'content_hash', LIMITS.id, { required: true });
  if (!Number.isInteger(item.project_id)) throw new HttpError(400, 'project_id is required');
  const at = item.occurred_at;
  if (!Number.isInteger(at) || at < 0 || at > Date.now() + CLOCK_SKEW_MS) throw new HttpError(400, 'occurred_at must be epoch milliseconds');
  const base = { kind, id, hash, at, projectId: item.project_id, type: text(item.type, 'type', LIMITS.tag), session: text(item.session, 'session', LIMITS.id),
    tool: text(item.tool, 'tool', LIMITS.tag), files: fileList(item.files) };
  const field = name => text(item[name], name, LIMITS.body);
  if (kind === 'finding') {
    const title = text(item.title, 'title', LIMITS.title, { required: true });
    return { ...base, title, body: field('body') ?? title, result: null, next: null };
  }
  const request = text(item.request, 'request', LIMITS.body, { required: true });
  const body = [request, field('result'), field('next_steps')].filter(Boolean).join('\n');
  return { ...base, title: request.slice(0, LIMITS.title), body, result: field('result'), next: field('next_steps') };
}

function parse(kind, item) {
  try { return { id: item?.id, record: toRecord(kind, item) }; }
  catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return { id: item?.id, result: { id: item?.id, status: 'rejected', reason: error.message } };
  }
}

async function existing(db, records) {
  if (!records.length) return new Map();
  const marks = records.map(() => '?').join(',');
  const { results } = await db.prepare(`SELECT kind, ext_id, content_hash, deleted, session, repo FROM records WHERE ext_id IN (${marks})`)
    .bind(...records.map(r => r.id)).all();
  return new Map(results.map(row => [`${row.kind}:${row.ext_id}`, row]));
}

function write(db, r, meta) {
  return db.prepare(`INSERT INTO records (ext_id, kind, project_id, title, body, result, next_steps, source, device,
      content_hash, occurred_at, tok_title, tok_body, type, session, tool, files, repo, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(kind, ext_id) DO UPDATE SET title = excluded.title, body = excluded.body, result = excluded.result,
      next_steps = excluded.next_steps, content_hash = excluded.content_hash, occurred_at = excluded.occurred_at,
      tok_title = excluded.tok_title, tok_body = excluded.tok_body, type = excluded.type, session = excluded.session,
      tool = excluded.tool, files = excluded.files, repo = excluded.repo, category = excluded.category,
      repo_guess = NULL, repo_guess_source = NULL, version = version + 1
    WHERE records.deleted = 0`)
    .bind(r.id, r.kind, r.projectId, r.title, r.body, r.result, r.next, meta.source, meta.device,
      r.hash, r.at, tokenize(r.title), tokenize([r.body, ...r.files].join('\n')), r.type, r.session, r.tool, JSON.stringify(r.files),
      r.repo, categorize(r.title, r.body, r.files));
}

async function knownProjects(db) {
  const { results } = await db.prepare('SELECT id, key FROM projects').all();
  return new Map(results.map(row => [row.id, row.key]));
}

export async function syncBatch(db, payload) {
  const meta = { source: text(payload.source, 'source', 40), device: text(payload.device, 'device', 100) };
  const items = [['finding', payload.findings], ['turn', payload.turns]]
    .flatMap(([kind, list]) => (Array.isArray(list) ? list : []).map(item => [kind, item]));
  if (items.length > MAX_ITEMS) throw new HttpError(413, `at most ${MAX_ITEMS} items per batch`);
  const parsed = items.map(([kind, item]) => parse(kind, item));
  const records = parsed.flatMap(p => (p.record ? [p.record] : []));
  if (records.reduce((sum, r) => sum + r.body.length, 0) > MAX_BATCH_CHARS) throw new HttpError(413, 'batch text too large');
  const [old, projects] = await Promise.all([existing(db, records), knownProjects(db)]);
  const written = [];
  const replaced = [];
  const results = parsed.map(({ id, record, result }) => {
    if (result) return result;
    if (!projects.has(record.projectId)) return { id, status: 'rejected', reason: 'unknown project' };
    const before = old.get(`${record.kind}:${record.id}`);
    if (before?.deleted) return { id, status: 'deleted' };
    if (before?.content_hash === record.hash) return { id, status: 'duplicate' };
    written.push({ ...record, repo: inferRepo(record.files, projects.get(record.projectId)) });
    if (before) replaced.push(before);
    return { id, status: 'accepted' };
  });
  // A storage failure throws, so the client keeps the data and retries the whole batch.
  // Sharing is part of that batch: a retry finds stored records to be duplicates and would not share for them again.
  if (written.length) {
    const extIds = written.map(r => r.id);
    const voted = votedSessions(written);
    const sessions = [...new Set(written.map(r => r.session).filter(Boolean))];
    await db.batch([clearGuesses(db, { extIds, sessions: voted }), ...written.map(r => write(db, r, meta)), shareRepos(db, sessions)]);
    // A replaced record may have left another session, which loses its vote. A session that gets a vote has normally just
    // shared its repository, but not while some of its records are unclassified.
    await updateGuesses(db, { extIds, sessions: [...new Set([...voted, ...votedSessions(replaced)])] });
  }
  return { results };
}
