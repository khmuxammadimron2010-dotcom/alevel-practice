-- Text versions of picture questions (see "Text versions of picture questions" in CLAUDE.md).
-- questions.text_version_of: this question is the TEXT version of that picture question. NULL = an ordinary question.
-- The two are swapped with questions.retired_at: only one of them is in use at a time, and nothing is deleted.
ALTER TABLE questions ADD COLUMN IF NOT EXISTS text_version_of integer REFERENCES questions(id) ON DELETE SET NULL;
-- One text version per picture question (and the index makes "find the other one" fast).
CREATE UNIQUE INDEX IF NOT EXISTS questions_text_version_of ON questions (text_version_of) WHERE text_version_of IS NOT NULL;
