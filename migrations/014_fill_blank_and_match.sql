-- Two new question types: fill_blank (type words into blanks) and match (match numbered items to lettered choices).
-- Both are marked instantly by code (never by the AI).
--
-- STUDENT-SAFE columns on questions (students may see these):
--   items       match only: JSON array of the numbered left-hand items. The existing `options` column holds the lettered A..D choices.
--   blank_count fill_blank only: how many {{1}}..{{n}} blanks the question text has.
-- SCHEME columns on mark_schemes (teacher / marking code only; never read by student code):
--   blanks      fill_blank: [{"accepted": ["Pa", "pascal"], "marks": 1}, ...] in blank order
--   pairs       match:      [{"option": 2, "marks": 1}, ...] in item order (option = 0-based index into questions.options)
--
-- Answers are stored as JSON text in the existing answers.answer_text column:
--   fill_blank  ["Pa","","N"]     match  [1,null,0]   (null = not answered)
-- so no answer column is added.

-- The old check (written inline in 002, so Postgres named it questions_type_check) only allowed long | short | mcq.
ALTER TABLE questions DROP CONSTRAINT questions_type_check;
ALTER TABLE questions ADD CONSTRAINT questions_type_check
  CHECK (type IN ('long', 'short', 'mcq', 'fill_blank', 'match'));

ALTER TABLE questions ADD COLUMN items jsonb;
ALTER TABLE questions ADD COLUMN blank_count integer;

ALTER TABLE questions ADD CONSTRAINT questions_fill_blank_needs_count
  CHECK (type <> 'fill_blank' OR (blank_count IS NOT NULL AND blank_count >= 1));
ALTER TABLE questions ADD CONSTRAINT questions_match_needs_items
  CHECK (type <> 'match' OR (
    items IS NOT NULL AND jsonb_typeof(items) = 'array'
    AND options IS NOT NULL AND jsonb_typeof(options) = 'array'));

ALTER TABLE mark_schemes ADD COLUMN blanks jsonb;
ALTER TABLE mark_schemes ADD COLUMN pairs jsonb;
