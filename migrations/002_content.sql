-- Subjects, topics, questions and (separately!) mark schemes.

CREATE TABLE subjects (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE topics (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subject_id integer NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  name       text NOT NULL,
  UNIQUE (subject_id, name)                      -- also indexes "topics of a subject"
);

CREATE TABLE questions (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  topic_id   integer NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  level      text NOT NULL CHECK (level IN ('AS', 'A2')),
  type       text NOT NULL CHECK (type IN ('long', 'short', 'mcq')),
  text       text NOT NULL,
  options    jsonb,                              -- mcq only: JSON array of option strings
  max_marks  integer NOT NULL CHECK (max_marks > 0),
  image_url  text,                               -- optional picture shown with the question
  -- Fingerprint of the question wording. Used so that re-uploading the same
  -- question UPDATES it instead of creating a duplicate.
  text_hash  text GENERATED ALWAYS AS (md5(lower(btrim(text)))) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT questions_mcq_needs_options
    CHECK (type <> 'mcq' OR (options IS NOT NULL AND jsonb_typeof(options) = 'array')),
  -- Same topic + level + wording = same question. The leading columns
  -- (topic_id, level) also serve the "give me the questions for this topic" query.
  UNIQUE (topic_id, level, text_hash)
);

-- The marking scheme lives in its OWN table so that no student query can
-- ever pick it up by accident. Only lib/admin/ and lib/marking/ may read it.
CREATE TABLE mark_schemes (
  question_id      integer PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
  points           jsonb,    -- long:  JSON array of scheme point strings
  correct_option   integer,  -- mcq:   0-based index into questions.options
  accepted_answers jsonb     -- short: JSON array of accepted answer strings
);
