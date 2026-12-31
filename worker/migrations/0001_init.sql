CREATE TABLE projects (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL
);

CREATE TABLE records (
  ref INTEGER PRIMARY KEY AUTOINCREMENT,
  ext_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('finding', 'turn', 'note')),
  project_id INTEGER REFERENCES projects(id),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  result TEXT,
  next_steps TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  source TEXT,
  device TEXT,
  type TEXT,
  session TEXT,
  tool TEXT,
  files TEXT NOT NULL DEFAULT '[]',
  content_hash TEXT,
  occurred_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted INTEGER NOT NULL DEFAULT 0,
  tok_title TEXT NOT NULL DEFAULT '',
  tok_body TEXT NOT NULL DEFAULT '',
  UNIQUE (kind, ext_id)
);
CREATE INDEX records_by_ext_id ON records (ext_id);
CREATE INDEX records_by_kind ON records (kind, deleted, occurred_at DESC);
CREATE INDEX records_latest ON records (project_id, kind, deleted, occurred_at DESC);

CREATE VIRTUAL TABLE records_fts USING fts5(tok_title, tok_body, content='records', content_rowid='ref');

CREATE TRIGGER records_ai AFTER INSERT ON records BEGIN
  INSERT INTO records_fts (rowid, tok_title, tok_body) VALUES (new.ref, new.tok_title, new.tok_body);
END;

CREATE TRIGGER records_au AFTER UPDATE ON records BEGIN
  INSERT INTO records_fts (records_fts, rowid, tok_title, tok_body) VALUES ('delete', old.ref, old.tok_title, old.tok_body);
  INSERT INTO records_fts (rowid, tok_title, tok_body) VALUES (new.ref, new.tok_title, new.tok_body);
END;
