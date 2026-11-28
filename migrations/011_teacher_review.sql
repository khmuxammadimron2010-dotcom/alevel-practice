-- Phase 5: the teacher can override a mark / feedback, or confirm the AI's mark.
-- Nothing is ever lost: the first time a teacher changes an answer, the mark, feedback and
-- marker that were there are copied into the original_* columns and stay there.
-- All of these columns are TEACHER-ONLY: student queries never select them.
ALTER TABLE answers
  ADD COLUMN original_mark       integer,   -- the code/AI mark before the first override
  ADD COLUMN original_feedback   text,      -- the code/AI feedback before the first override
  ADD COLUMN original_marked_by  text,      -- 'code' or 'ai': who gave the original mark
  ADD COLUMN overridden_by       integer REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN overridden_at       timestamptz, -- set = a teacher changed this answer (the AI worker must never touch it again)
  ADD COLUMN reviewed_by         integer REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN reviewed_at         timestamptz; -- "Mark as reviewed, keep AI mark" (needs_review turned off, mark unchanged)
