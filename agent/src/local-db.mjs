// The part of the D1 interface the Worker code uses, backed by a SQLite file on this PC.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const MIGRATIONS = fileURLToPath(new URL('../../worker/migrations', import.meta.url));
// Several tools run hooks at the same time, so a writer waits for the others.
const BUSY_MS = 5000;

const OPEN_TRIES = 20;
const RETRY_MS = 100;
const wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Switching a new file to WAL does not wait for other processes the way writes do.
function connect(file) {
  for (let attempt = 1; ; attempt++) {
    const db = new DatabaseSync(file);
    try {
      db.exec(`PRAGMA busy_timeout = ${BUSY_MS}; PRAGMA journal_mode = WAL;`);
      requireFullTextSearch(db);
      migrate(db);
      return db;
    } catch (error) {
      try { db.close(); } catch {}
      if (attempt >= OPEN_TRIES || !/locked|busy/i.test(error.message)) throw error;
      wait(RETRY_MS);
    }
  }
}

// Node before 22.16 ships a SQLite without it.
function requireFullTextSearch(db) {
  if (db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS ok").get().ok) return;
  throw new Error('このPCに記憶を置くには Node 22.16 以降が必要です。');
}

function transaction(db, task) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = task();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// The same files the server applies, each once.
function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY)');
  const files = fs.readdirSync(MIGRATIONS).filter(name => name.endsWith('.sql')).sort();
  const applied = () => new Set(db.prepare('SELECT name FROM _migrations').all().map(row => row.name));
  if (files.every(name => applied().has(name))) return;
  transaction(db, () => {
    // Checked again inside the lock: another process may have just done it.
    const done = applied();
    for (const name of files.filter(n => !done.has(n))) {
      db.exec(fs.readFileSync(path.join(MIGRATIONS, name), 'utf8'));
      db.prepare('INSERT INTO _migrations (name) VALUES (?)').run(name);
    }
  });
}

function statement(db, sql, values = []) {
  const all = () => db.prepare(sql).all(...values);
  const run = () => ({ meta: { changes: Number(db.prepare(sql).run(...values).changes) } });
  return {
    bind: (...next) => statement(db, sql, next),
    all: async () => ({ results: all() }),
    first: async () => all()[0] ?? null,
    run: async () => run(),
    runNow: run,
  };
}

export function openLocalDb(dir, name = 'memory.db') {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = connect(path.join(dir, name));
  return {
    prepare: sql => statement(db, sql),
    // Like D1, a batch is all or nothing.
    batch: async statements => transaction(db, () => statements.map(s => s.runNow())),
    // A single file with no side files, for copies that other programs read.
    seal: () => db.exec('PRAGMA journal_mode = DELETE'),
    close: () => db.close(),
  };
}
