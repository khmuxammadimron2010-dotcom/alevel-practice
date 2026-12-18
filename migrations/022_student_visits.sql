-- Live student status and visit history.
--
-- student_visits: one row per VISIT of a logged-in student to the site (when they came, when they were last seen, how long the tab was
-- in front, how long it was in the background). The live "online / away" status itself is NOT stored: it lives in the server's memory
-- (lib/presence.ts); only the visit rows are kept, forever. A visit ends when the student has been quiet for a while, so "left" is the
-- last time the page reported in (last_seen_at).
--
-- attempts: what happened during one test, for the teacher who checks it (never shown to a student): how many times the student left the
-- test page, for how many seconds in all, and how many times a paste / copy was blocked.
CREATE TABLE student_visits (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at     timestamptz NOT NULL DEFAULT now(),
  last_seen_at   timestamptz NOT NULL DEFAULT now(),
  active_seconds integer NOT NULL DEFAULT 0,
  away_seconds   integer NOT NULL DEFAULT 0
);
CREATE INDEX student_visits_user_started ON student_visits (user_id, started_at DESC);

ALTER TABLE attempts ADD COLUMN away_count   integer NOT NULL DEFAULT 0;
ALTER TABLE attempts ADD COLUMN away_seconds integer NOT NULL DEFAULT 0;
ALTER TABLE attempts ADD COLUMN paste_blocks integer NOT NULL DEFAULT 0;
ALTER TABLE attempts ADD COLUMN copy_blocks  integer NOT NULL DEFAULT 0;
