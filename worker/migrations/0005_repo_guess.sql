-- The guessed repository of a record stored without one, so that the viewer does not work it out again for each answer.
-- repo_guess: NULL = not guessed yet, '' = guessed and none found, otherwise the name. It only means something while repo is NULL.
-- repo_guess_source: what the guess is based on ('path', 'session' or 'title'), NULL without a guess.
ALTER TABLE records ADD COLUMN repo_guess TEXT;
ALTER TABLE records ADD COLUMN repo_guess_source TEXT;

-- For filters and counts, which show "not guessed yet" and "none found" alike. Queries must spell the COALESCE the same way.
CREATE INDEX records_by_guess ON records (deleted, COALESCE(repo_guess, ''), occurred_at DESC, ref DESC) WHERE repo IS NULL;
-- What is left to guess. A record leaves it once it is guessed, so it is normally empty.
CREATE INDEX records_pending_guess ON records (ref) WHERE deleted = 0 AND repo IS NULL AND repo_guess IS NULL;
