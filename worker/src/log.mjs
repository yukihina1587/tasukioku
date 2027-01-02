// A turn reported by an app that has no hooks. Nothing on the PC has filtered it, so secrets are
// masked here, and private topics are classified like any other record.
import { maskPatterns } from '../../spec/mask.mjs';
import { tokenize } from '../../spec/tokenize.mjs';
import { categorize, inferRepo } from './classify.mjs';
import { updateGuesses } from './guess.mjs';
import { HttpError, text } from './http.mjs';
import { LIMITS, projectId } from './store.mjs';

const CHARS = { request: 700, result: 2000, next: 600 };
const MAX_FILES = 20;
const MAX_PATH = 200;
// Longer than any real path, and short enough to search for secrets.
const MAX_PATH_INPUT = 1000;

// Oversized input is refused first, as searching it for secrets costs CPU time. It is masked before
// it is cut, so that a cut cannot leave half a secret that no pattern matches.
function field(value, name, max, options) {
  const clean = maskPatterns(text(value, name, LIMITS.body) ?? '').trim().slice(0, max);
  if (!clean && options?.required) throw new HttpError(400, `${name} is required`);
  return clean || null;
}

const digest = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
  .map(byte => byte.toString(16).padStart(2, '0')).join('');

export async function logTurn(db, args) {
  const key = text(args.project, 'project', LIMITS.key, { required: true });
  const request = field(args.request, 'request', CHARS.request, { required: true });
  const result = field(args.result, 'result', CHARS.result, { required: true });
  const next = field(args.next_steps, 'next_steps', CHARS.next);
  const tool = field(args.tool, 'tool', LIMITS.tag);
  const files = (Array.isArray(args.files) ? args.files : []).filter(f => typeof f === 'string' && f && f.length <= MAX_PATH_INPUT)
    .slice(0, MAX_FILES).map(f => maskPatterns(f).slice(-MAX_PATH));
  const title = request.slice(0, LIMITS.title);
  const body = [request, result, next].filter(Boolean).join('\n');
  // A guessed key would record into a project that no handoff ever reads.
  const project = await projectId(db, key).catch(error => {
    throw error.status === 404 ? new HttpError(404, 'unknown project: use a key exactly as the projects tool lists it') : error;
  });
  // The same report sent twice on one day is one record; the same words on another day are new work.
  const day = new Date().toISOString().slice(0, 10);
  const id = `log:${(await digest(JSON.stringify([day, project, request, result, next, files]))).slice(0, 48)}`;
  const added = await db.prepare(`INSERT INTO records (ext_id, kind, project_id, title, body, result, next_steps, source, content_hash,
      occurred_at, tok_title, tok_body, tool, files, repo, category) VALUES (?, 'turn', ?, ?, ?, ?, ?, 'mcp', ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(kind, ext_id) DO NOTHING RETURNING ref`)
    .bind(id, project, title, body, result, next, id.slice(4), Date.now(), tokenize(title), tokenize([body, ...files].join('\n')), tool,
      JSON.stringify(files), inferRepo(files, key), categorize(title, body))
    .first();
  if (added) {
    await updateGuesses(db, { refs: [added.ref] });
    return { ref: `t${added.ref}`, status: 'recorded' };
  }
  const before = await db.prepare(`SELECT ref, deleted FROM records WHERE kind = 'turn' AND ext_id = ?`).bind(id).first();
  return { ref: `t${before.ref}`, status: before.deleted ? 'deleted' : 'duplicate' };
}
