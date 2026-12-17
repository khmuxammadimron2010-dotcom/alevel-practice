-- "Send to teacher" per answer. While a student is still working on a test they can send an answer that is ready:
-- a teacher can then check it at once, before the test is finished. `sent_at` is set when the student presses Send
-- (NULL = not sent). A sent answer is locked: the student can no longer change it. The student still sees no mark
-- until the WHOLE test has been checked and finished. Nothing existing changes (every old answer has sent_at NULL).
ALTER TABLE answers ADD COLUMN sent_at timestamptz;

-- The teacher's list looks for unfinished tests that have sent answers; this keeps that lookup cheap.
CREATE INDEX answers_sent_idx ON answers (attempt_id) WHERE sent_at IS NOT NULL;
