-- Question ownership: which staff member (Main Admin or approved teacher) owns each question.
--
-- Ownership ONLY records who owns a question. It changes nothing students see, and nothing about marks, attempts or results:
-- no student query reads this column. A teacher may edit only their own questions; the Main Admin may edit all of them and
-- can hand questions to a teacher with the "Assign questions" tool on /admin/questions.
--
-- Existing questions start with NO owner (NULL). New questions and CSV / topical-pack imports record the logged-in uploader.
-- If an owner's account is ever deleted the question simply goes back to "no owner" (the question is never deleted with it).
ALTER TABLE questions ADD COLUMN owner_id integer REFERENCES users(id) ON DELETE SET NULL;

-- The owner filter on the Main Admin's question list, and the assign tool's "only questions with no owner".
CREATE INDEX questions_owner_idx ON questions (owner_id);
