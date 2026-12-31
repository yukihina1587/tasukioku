ALTER TABLE records ADD COLUMN repo TEXT;
ALTER TABLE records ADD COLUMN category TEXT;

CREATE INDEX records_by_repo ON records (deleted, repo, occurred_at DESC);
CREATE INDEX records_by_category ON records (deleted, category, occurred_at DESC);
CREATE INDEX records_by_session ON records (session);

-- Only a change of the searched text needs the index rebuilt; other updates must stay cheap.
DROP TRIGGER records_au;
CREATE TRIGGER records_au AFTER UPDATE OF tok_title, tok_body ON records BEGIN
  INSERT INTO records_fts (records_fts, rowid, tok_title, tok_body) VALUES ('delete', old.ref, old.tok_title, old.tok_body);
  INSERT INTO records_fts (rowid, tok_title, tok_body) VALUES (new.ref, new.tok_title, new.tok_body);
END;
