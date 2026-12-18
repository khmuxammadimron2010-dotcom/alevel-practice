-- A short explanation shown before a topic's questions, and an optional difficulty for each question.
-- topics.intro: plain text (blank line = new paragraph). NULL / empty = no explanation page.
-- questions.difficulty: 1 easy, 2 medium, 3 harder. NULL = worked out from the type and marks (see lib/student/attempts.ts).
ALTER TABLE topics ADD COLUMN IF NOT EXISTS intro text;
ALTER TABLE questions ADD COLUMN IF NOT EXISTS difficulty smallint CHECK (difficulty IS NULL OR difficulty BETWEEN 1 AND 3);
