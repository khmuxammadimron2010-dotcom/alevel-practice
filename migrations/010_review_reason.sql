-- Why the AI flagged an answer for the teacher (answers.needs_review = true). Teacher-only text:
-- student pages never select this column. Phase 5 shows it next to the answers that need review.
ALTER TABLE answers ADD COLUMN review_reason text;
