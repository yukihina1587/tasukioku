import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, project TEXT, first_prompt TEXT, prompt TEXT, files TEXT NOT NULL DEFAULT '[]', denied INTEGER NOT NULL DEFAULT 0, seen TEXT);
CREATE TABLE IF NOT EXISTS turns (id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT, project TEXT, tool TEXT,
  request TEXT, result TEXT, next_steps TEXT, answer TEXT, files TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS findings (id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT, project TEXT, tool TEXT,
  type TEXT, title TEXT, body TEXT, files TEXT, created_at INTEGER);`;

export const dbFile = dir => path.join(dir, 'recorder.db');

export function openStore(dir, { readOnly = false } = {}) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  if (!readOnly) {
    // Prompts are private: keep other local users out.
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
  }
  const db = new DatabaseSync(dbFile(dir), { readOnly });
  // Several tools can fire hooks at the same moment.
  db.exec('PRAGMA busy_timeout = 3000');
  if (!readOnly) db.exec(SCHEMA);
  return db;
}
