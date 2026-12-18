-- A new question kind: PICTURE MULTIPLE CHOICE ("pic_mcq").
--
-- The question is a picture (for example a Cambridge 9700 Paper 1 page cut out of a PDF) and the student chooses A, B, C or D.
--   * the picture lives where every picture question's picture lives: question_images + questions.image_url (008)
--   * questions.options holds the four fixed labels ["A","B","C","D"]; the student saves the chosen label's NUMBER (0..3), exactly
--     like a text mcq, so autosave, the results page and the teacher pages need no special storage
--   * the CORRECT letter is stored only in mark_schemes.correct_option (0 = A ... 3 = D): the teacher-side table that no student
--     code ever reads. Nothing about it is added to any student-facing table.
--   * every pic_mcq is worth exactly 1 mark and is marked instantly by code when the test is finished.
--
-- The old type check (014) allowed long | short | mcq | fill_blank | match.
ALTER TABLE questions DROP CONSTRAINT questions_type_check;
ALTER TABLE questions ADD CONSTRAINT questions_type_check
  CHECK (type IN ('long', 'short', 'mcq', 'fill_blank', 'match', 'pic_mcq'));

-- A picture multiple-choice question always has the four labels A-D and is worth one mark. (Only pic_mcq rows are affected, and
-- none exist yet, so this cannot fail on the live data. The importer also checks that the correct letter is 0..3.)
ALTER TABLE questions ADD CONSTRAINT questions_pic_mcq_shape
  CHECK (type <> 'pic_mcq' OR (
    options = '["A","B","C","D"]'::jsonb AND max_marks = 1));
