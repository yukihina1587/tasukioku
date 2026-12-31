// Reads claude-mem's database for a one-time import. Same interface as recorder.mjs.
import fs from 'node:fs';
import { createRequire } from 'node:module';

// Their names on the left are translated to ours.
const TABLES = { finding: 'observations', turn: 'session_summaries' };

// An unreadable time maps to 0 rather than "now", so ids and hashes stay stable between runs.
function toEpoch(value) {
  if (/^\d+$/.test(String(value))) return Number(value) < 1e12 ? Number(value) * 1000 : Number(value);
  const parsed = Date.parse(String(value ?? '').replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : 0;
}

const joined = (...values) => values.filter(Boolean).join('\n\n');

// claude-mem stores file lists as JSON text.
function list(value) {
  try {
    const parsed = JSON.parse(value ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(f => typeof f === 'string') : [];
  } catch { return []; }
}

// Decoded before joining: JSON escaping would hide secrets and denied words from the masking.
function lines(value) {
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(item => (typeof item === 'string' ? item : Object.values(item ?? {}).join(' '))).join('\n');
  } catch {}
  return value;
}

function normalize(kind, row) {
  const at = toEpoch(row.created_at_epoch ?? row.created_at);
  const base = { kind, localId: row.id, type: String(row.type || '').toLowerCase(), session: row.memory_session_id ?? null, occurredAt: at,
    // Only changed files: a turn that lists files counts as work in the handoff.
    files: list(row.files_modified ?? row.files_edited) };
  if (kind === 'finding') {
    return { ...base, fields: { title: row.title || row.subtitle || '(untitled)', body: joined(row.subtitle, lines(row.facts), row.narrative, row.text) } };
  }
  return {
    ...base,
    fields: {
      request: row.request || row.investigated || '(summary)',
      result: joined(row.learned, row.completed, row.notes), next_steps: row.next_steps,
    },
  };
}

function openDb(file) {
  if (!fs.existsSync(file)) throw new Error(`claude-mem DB not found: ${file}`);
  // Loaded lazily so that setup can report an old Node version instead of crashing on import.
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  const columns = table => db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  const has = table => columns(table).length > 0;
  const findingColumns = columns(TABLES.finding);
  const typed = findingColumns.includes('type');
  // claude-mem marks some records sensitive: they, and summaries of their sessions, stay on this PC.
  const allowed = {
    finding: typed ? "AND lower(coalesce(type, '')) <> 'sensitive'" : '',
    turn: typed && findingColumns.includes('memory_session_id') && columns(TABLES.turn).includes('memory_session_id')
      ? "AND coalesce(memory_session_id, '') NOT IN (SELECT coalesce(memory_session_id, '-') FROM observations WHERE lower(type) = 'sensitive')"
      : '',
  };
  return {
    name: 'claude-mem',
    read: (kind, project, afterId, limit) => (has(TABLES[kind])
      ? db.prepare(`SELECT * FROM ${TABLES[kind]} WHERE project = ? AND id > ? ${allowed[kind]} ORDER BY id LIMIT ?`)
        .all(project, afterId, limit).map(row => normalize(kind, row))
      : []),
    get: (kind, id) => {
      const row = has(TABLES[kind]) ? db.prepare(`SELECT * FROM ${TABLES[kind]} WHERE id = ?`).get(id) : undefined;
      return row ? normalize(kind, row) : null;
    },
    close: () => db.close(),
  };
}

export const openClaudeMem = file => () => openDb(file);
