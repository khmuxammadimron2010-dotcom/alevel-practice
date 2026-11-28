-- Picture questions, e.g. Cambridge past-paper pages that only exist as images.
--
-- question_images: the QUESTION as a picture. It is shown to logged-in students, served by
--   /api/question-images/<id> (a login is required). `version` is a short hash of the bytes;
--   it goes into the URL (?v=...) so browsers can cache the picture for a long time and still
--   see a new one after a re-import.
CREATE TABLE question_images (
  question_id  integer PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
  content_type text  NOT NULL DEFAULT 'image/png',
  data         bytea NOT NULL,
  version      text  NOT NULL
);

-- The official MARK SCHEME as a picture. Lives in mark_schemes, so exactly like the text scheme
-- it is only ever read by lib/admin/ and lib/marking/ (phase 4 will show it to the AI marker).
-- A question can have scheme points (text), a scheme picture, or both.
ALTER TABLE mark_schemes ADD COLUMN image bytea;
ALTER TABLE mark_schemes ADD COLUMN image_type text;
