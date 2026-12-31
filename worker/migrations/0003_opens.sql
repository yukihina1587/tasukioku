-- How often an agent fetched a record's body. Kept apart so that records are not rewritten.
CREATE TABLE opens (ref INTEGER PRIMARY KEY, count INTEGER NOT NULL, last_at INTEGER NOT NULL);
