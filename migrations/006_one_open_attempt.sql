-- A student can have only ONE unfinished attempt per test (same topic + level).
-- Starting the same test again resumes it (the app checks first); this index is the
-- safety net for a double click or two open tabs: the database itself refuses a duplicate.
--
-- COALESCE: NULL means "whole subject" (topic) / "both levels" (level). NULLs are never
-- equal to each other in a unique index, so we swap them for fixed values first.
CREATE UNIQUE INDEX attempts_one_open_idx
  ON attempts (user_id, COALESCE(topic_id, 0), COALESCE(level, 'both'))
  WHERE status = 'in_progress';
