import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { LOCAL_URL, readToken } from './config.mjs';
import { mask } from './mask.mjs';
import { serverFetch } from './server.mjs';
import { open as openRecorder } from './sources/recorder.mjs';

const MAX_ITEMS = 20;
// Far below the server limit: tokenizing costs CPU time, and the free plan allows little per request.
export const MAX_BATCH_CHARS = 10000;
const LIMITS = { title: 300, body: 8000, request: 2000, result: 4000, next_steps: 2000 };
const CUT_MARK = ' …(省略)';
const PAGE = 500;
const TIMEOUT_MS = 30000;
const LOOP_MARKERS = ['<tasukioku-context>', 'mcp__tasukioku__'];

const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 32);
const stateFile = cfg => path.join(cfg.dir, 'sync-state.json');

export function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return fallback; }
}

function writeJson(file, value) {
  fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(value, null, 2));
  fs.renameSync(`${file}.${process.pid}.tmp`, file);
}

export function alert(cfg, message) {
  fs.appendFileSync(path.join(cfg.dir, 'alerts.log'), `${new Date().toISOString()} ${message}\n`);
}

// Random per PC and not in config.json, so copying the config never makes two PCs share ids.
function installId(cfg) {
  const file = path.join(cfg.dir, 'install-id');
  try { fs.writeFileSync(file, randomUUID(), { flag: 'wx' }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  return fs.readFileSync(file, 'utf8').trim();
}

function cut(value, max) {
  if (value.length <= max) return value;
  let end = max - CUT_MARK.length;
  // Do not split a surrogate pair.
  if (value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) end -= 1;
  return value.slice(0, end) + CUT_MARK;
}

function skipReason(record, cfg) {
  // Compare the raw values: JSON escaping would hide terms with quotes or backslashes.
  const values = [...Object.values(record.fields), ...(record.files ?? [])].map(v => String(v ?? '').toLowerCase());
  const contains = term => values.some(v => v.includes(term.toLowerCase()));
  if (LOOP_MARKERS.some(contains)) return 'own-output';
  if (cfg.denyTerms.some(term => term && contains(term))) return 'deny-term';
  return null;
}

// Extra columns. The session is hashed: only its identity matters on the server.
function toMeta(record, cfg) {
  const files = (record.files ?? []).map(f => mask(String(f), cfg.redactTerms));
  return {
    ...(record.type && { type: record.type.slice(0, 40) }),
    ...(record.session && { session: hash(String(record.session)) }),
    ...(record.tool && { tool: record.tool }),
    ...(files.length && { files }),
  };
}

function toItem(record, cfg, namespace) {
  const fields = Object.fromEntries(Object.entries(record.fields)
    .filter(([, value]) => value)
    .map(([name, value]) => [name, cut(mask(value, cfg.redactTerms), LIMITS[name])]));
  const meta = toMeta(record, cfg);
  return {
    // The time is part of the id so that a recreated database cannot reuse old ids.
    id: hash(`${namespace}\n${record.kind}\n${record.localId}\n${record.occurredAt}`),
    content_hash: hash(JSON.stringify([fields, meta, record.occurredAt])),
    occurred_at: record.occurredAt,
    ...fields,
    ...meta,
  };
}

// Start over if the row at the saved position is gone or differs (the database was recreated).
function startAfter(source, kind, saved) {
  if (!saved) return 0;
  return source.get(kind, saved.id)?.occurredAt === saved.at ? saved.id : 0;
}

function readAll(source, kind, name, after) {
  const all = [];
  for (let from = after; ;) {
    const page = source.read(kind, name, from, PAGE);
    all.push(...page);
    if (page.length < PAGE) return all;
    from = page.at(-1).localId;
  }
}

// Only a missing file means a fresh start: resetting on a read error could send declined records.
function readState(cfg) {
  try { return JSON.parse(fs.readFileSync(stateFile(cfg), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error(`cannot read sync-state.json: ${error.message}`);
  }
}

// One pending list per (project, kind), so a project added later still gets its history.
export function collect(cfg, open = openRecorder) {
  const source = open(cfg);
  try {
    fs.mkdirSync(cfg.dir, { recursive: true });
    const state = readState(cfg);
    const namespace = `${installId(cfg)}\n${source.name}`;
    return Object.entries(cfg.projects).flatMap(([name, key]) => ['turn', 'finding'].map(kind => {
      const cursor = `${source.name}:${kind}:${name}`;
      const entries = readAll(source, kind, name, startAfter(source, kind, state[cursor])).map(record => {
        const reason = record.occurredAt <= (state[`floor:${cursor}`] ?? -1) ? 'declined' : skipReason(record, cfg);
        return { localId: record.localId, at: record.occurredAt, reason, item: reason ? null : toItem(record, cfg, namespace) };
      });
      return { cursor, key, name, kind, source: source.name, entries };
    })).filter(group => group.entries.length);
  } finally { source.close(); }
}

// Counted the way the server counts: a finding without a body is stored with its title as body.
const size = item => (item.request === undefined
  ? (item.body ?? item.title).length
  : ['request', 'result', 'next_steps'].reduce((sum, n) => sum + (item[n]?.length ?? 0) + 1, 0));

export function batches(entries) {
  const out = [];
  let chars = 0;
  let count = 0;
  for (const entry of entries) {
    const length = entry.item ? size(entry.item) : 0;
    const full = entry.item && count > 0 && (count >= MAX_ITEMS || chars + length > MAX_BATCH_CHARS);
    if (!out.length || full) { out.push([]); chars = 0; count = 0; }
    out.at(-1).push(entry);
    chars += length;
    count += entry.item ? 1 : 0;
  }
  return out;
}

async function post(cfg, token, pathname, body, fetchImpl) {
  const response = await fetchImpl(cfg.endpoint + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    // The server's reason is a short fixed message; it is cut in case something else answered.
    const reason = await response.json().then(body => String(body.error ?? '').slice(0, 120), () => '');
    throw Object.assign(new Error(`${pathname} failed (${response.status}${reason ? `: ${reason}` : ''})`), { status: response.status });
  }
  return response.json();
}

async function send(ctx, group, projectId, entries) {
  const items = entries.filter(e => e.item).map(e => ({ ...e.item, project_id: projectId }));
  if (!items.length) return [];
  const list = group.kind === 'finding' ? 'findings' : 'turns';
  const body = { source: group.source, device: mask(ctx.cfg.device, ctx.cfg.redactTerms), [list]: items };
  try {
    return (await post(ctx.cfg, ctx.token, '/v1/sync/batch', body, ctx.fetchImpl)).results;
  } catch (error) {
    // Too large or too slow for the server: try smaller pieces before giving up.
    if (items.length < 2 || !(error.status === 413 || error.status >= 500)) throw error;
    const half = Math.ceil(entries.length / 2);
    return [...await send(ctx, group, projectId, entries.slice(0, half)), ...await send(ctx, group, projectId, entries.slice(half))];
  }
}

// Where memory is kept may be switched while a sync is running.
function moved(cfg) {
  const saved = readJsonFile(path.join(cfg.dir, 'config.json'), null)?.endpoint;
  if (!saved) return false;
  return (saved === 'local' ? LOCAL_URL : saved.replace(/\/$/, '')) !== cfg.endpoint;
}

async function syncGroup(ctx, group, totals) {
  const project = { project_key: group.key, display_name: group.key };
  const { project_id } = await post(ctx.cfg, ctx.token, '/v1/projects/resolve', project, ctx.fetchImpl);
  for (const batch of batches(group.entries)) {
    // A failure throws here, so the cursor stays and the batch is sent again.
    const results = await send(ctx, group, project_id, batch);
    for (const result of results) {
      totals[result.status] += 1;
      // The server says the item itself is invalid: record it and move on instead of blocking forever.
      const local = batch.find(e => e.item?.id === result.id)?.localId;
      if (result.status === 'rejected') alert(ctx.cfg, `rejected ${group.cursor} #${local}: ${result.reason}`);
    }
    totals.skipped += batch.filter(e => e.reason).length;
    // Left unmarked, the batch goes to the new place next time.
    if (moved(ctx.cfg)) return;
    const last = batch.at(-1);
    // Re-read so that a concurrent run does not lose the other cursors.
    writeJson(stateFile(ctx.cfg), { ...readJsonFile(stateFile(ctx.cfg), {}), [group.cursor]: { id: last.localId, at: last.at } });
  }
}

function writeStatus(cfg, errors) {
  errors.forEach(e => alert(cfg, `sync failed ${e}`));
  writeJson(path.join(cfg.dir, 'sync-status.json'), { at: new Date().toISOString(), ok: !errors.length, error: errors[0] ?? null });
}

// Every failure is recorded, because hook runs have nowhere else to report it.
export async function runSync(cfg, options) {
  try { return await sendAll(cfg, options); }
  catch (error) {
    writeStatus(cfg, [error.message]);
    throw error;
  }
}

// Marks everything recorded so far as handled without sending it.
export function skipPending(cfg) {
  const marks = collect(cfg).flatMap(g => [
    [g.cursor, { id: g.entries.at(-1).localId, at: g.entries.at(-1).at }],
    [`floor:${g.cursor}`, Math.max(...g.entries.map(e => e.at))],
  ]);
  writeJson(stateFile(cfg), { ...readState(cfg), ...Object.fromEntries(marks) });
}

async function sendAll(cfg, { fetchImpl = serverFetch(cfg), log = console.log, open } = {}) {
  const ctx = { cfg, fetchImpl, token: readToken(cfg, 'sync-token') };
  const totals = { accepted: 0, duplicate: 0, deleted: 0, rejected: 0, skipped: 0 };
  const errors = [];
  for (const group of collect(cfg, open)) {
    // One failing group must not block the others.
    try { await syncGroup(ctx, group, totals); }
    catch (error) { errors.push(`${group.cursor}: ${error.message}`); }
  }
  log(JSON.stringify(totals));
  if (errors.length) throw new Error(errors.join('; '));
  writeStatus(cfg, []);
  return totals;
}

export function preview(cfg, { log = console.log, open } = {}) {
  const entries = collect(cfg, open).flatMap(g => g.entries.map(e => ({ ...e, key: g.key, kind: g.kind })));
  const sendable = entries.filter(e => e.item);
  log(`送信対象 ${sendable.length}件、除外 ${entries.length - sendable.length}件`);
  for (const e of sendable.slice(-50)) log(`- [${e.kind}] ${e.item.title ?? e.item.request.slice(0, 100)} (${e.key})`);
  if (sendable.length > 50) log(`ほか ${sendable.length - 50}件も送ります。`);
  log('確認のみです。何も送っていません。');
  return { sendable: sendable.length };
}
