-- Retired questions: a retired question is left out of NEW tests. Nothing else changes: existing attempts, answers, results,
-- history, review and marking keep working, nothing is deleted, and a retired question can be restored.
--
-- retired_at  NULL = in use. Otherwise when it was retired. Student code only ever FILTERS on it (new tests and topic counts).
-- retired_by  who retired it (staff only). If that account is deleted it becomes NULL; the question stays retired.
--
-- Only adds two empty columns, so every existing question stays in use.
ALTER TABLE questions ADD COLUMN retired_at timestamptz;
ALTER TABLE questions ADD COLUMN retired_by integer REFERENCES users(id) ON DELETE SET NULL;
