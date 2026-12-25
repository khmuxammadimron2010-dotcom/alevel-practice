-- Letting the AI type out photo questions (see "AI types the photos" in CLAUDE.md).

-- The questions in use that are a whole PHOTO: picture multiple choice, or a question from a pack whose text only says which parts to
-- answer. Typed text with a diagram is not a photo. One rule, in one place.
CREATE VIEW photo_questions AS
  SELECT q.id
    FROM questions q
   WHERE q.retired_at IS NULL AND q.image_url IS NOT NULL AND q.text_version_of IS NULL
     AND (q.type = 'pic_mcq'
          OR q.text ~* '(^|\n)\s*answer each part and start each answer with its label:\s*\S'
          OR q.text ~* '\n\s*answer the question \[[0-9]+\]\s*$');

-- What the AI typed, waiting for the Hakimov. It is NOT a question: no student code reads this table (it holds marking scheme points).
-- A row with `problem` = this photo could not be typed (or the Hakimov keeps the photo).
CREATE TABLE question_drafts (
  question_id integer PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE, -- the photo question
  text        text,
  points      jsonb,  -- written questions: the scheme points
  options     jsonb,  -- multiple choice: the four choices
  boxes       jsonb,  -- where the diagrams stand on the photo (0..1000), so they can be cut out again
  diagram     bytea,  -- the diagrams cut out of the photo (PNG)
  warnings    jsonb NOT NULL DEFAULT '[]'::jsonb,
  problem     text,
  read_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((problem IS NULL) = (text IS NOT NULL))
);
