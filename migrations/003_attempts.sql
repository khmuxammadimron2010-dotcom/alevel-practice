-- Test attempts, answers, and daily AI usage.

CREATE TABLE attempts (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id   integer NOT NULL REFERENCES subjects(id),
  topic_id     integer REFERENCES topics(id),    -- NULL = whole subject
  level        text CHECK (level IN ('AS', 'A2')), -- NULL = both levels
  status       text NOT NULL DEFAULT 'in_progress'
               CHECK (status IN ('in_progress', 'queued', 'marking', 'done')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,                      -- when the student pressed Finish
  queued_at    timestamptz,                      -- queue order (oldest first)
  -- Queue bookkeeping (used by the worker in phase 4):
  locked_by    text,                             -- which worker took it
  locked_until timestamptz,                      -- lock EXPIRES, so a crash never strands an attempt
  retry_after  timestamptz,                      -- do not pick before this time (backoff)
  last_error   text,
  total_mark   integer,                          -- filled in when status = 'done'
  max_total    integer,
  done_at      timestamptz
);

-- Student history page: "my attempts, newest first".
CREATE INDEX attempts_user_idx ON attempts (user_id, started_at DESC);
-- The worker only looks at attempts still waiting or being marked; this
-- small partial index keeps that lookup fast however many old attempts exist.
CREATE INDEX attempts_queue_idx ON attempts (queued_at) WHERE status IN ('queued', 'marking');

CREATE TABLE answers (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  attempt_id     integer NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id    integer NOT NULL REFERENCES questions(id),
  answer_text    text NOT NULL DEFAULT '',
  mark           integer,                        -- NULL until marked
  awarded_points jsonb,                          -- scheme points that earned marks (JSON array of strings)
  feedback       text,
  needs_review   boolean NOT NULL DEFAULT false, -- AI was unsure: a teacher should look
  marked_by      text CHECK (marked_by IN ('code', 'ai', 'teacher')),
  marked_at      timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  -- One answer per question per attempt (also makes autosave a simple upsert
  -- and indexes "all answers of an attempt").
  UNIQUE (attempt_id, question_id)
);

-- Teacher dashboard: "answers that need review".
CREATE INDEX answers_needs_review_idx ON answers (id) WHERE needs_review;

-- One row per day: how much the AI has been used (for AI_DAILY_TOKEN_CAP).
CREATE TABLE ai_usage (
  day           date PRIMARY KEY,
  input_tokens  bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  requests      integer NOT NULL DEFAULT 0
);
