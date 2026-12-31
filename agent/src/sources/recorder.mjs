// Reads what the recorder stored. claude-mem.mjs has the same interface for imports.
import fs from 'node:fs';
import { dbFile, openStore } from '../../../recorder/src/store.mjs';

const TABLES = { turn: 'turns', finding: 'findings' };

const normalize = (kind, row) => ({
  kind, localId: row.id, type: row.type ?? '', session: row.session, tool: row.tool, files: JSON.parse(row.files ?? '[]'), occurredAt: row.created_at,
  fields: kind === 'turn'
    ? { request: row.request, result: row.result, next_steps: row.next_steps }
    : { title: row.title, body: row.body },
});

export function open(cfg) {
  const db = fs.existsSync(dbFile(cfg.dir)) ? openStore(cfg.dir, { readOnly: true }) : null;
  return {
    name: 'recorder',
    read: (kind, project, afterId, limit) => (db
      ? db.prepare(`SELECT * FROM ${TABLES[kind]} WHERE project = ? AND id > ? ORDER BY id LIMIT ?`).all(project, afterId, limit).map(row => normalize(kind, row))
      : []),
    get: (kind, id) => {
      const row = db?.prepare(`SELECT * FROM ${TABLES[kind]} WHERE id = ?`).get(id);
      return row ? normalize(kind, row) : null;
    },
    close: () => db?.close(),
  };
}
