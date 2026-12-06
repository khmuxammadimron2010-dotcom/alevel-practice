-- Teachers check the tests (no automatic marking for now).

-- Which subjects each teacher checks. The Main Admin ticks them on /admin/teachers. A finished test of a subject goes
-- to every approved teacher of that subject; a subject with no approved teacher goes to the Main Admin.
CREATE TABLE teacher_subjects (
  teacher_id  integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id  integer NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  assigned_by integer REFERENCES users(id) ON DELETE SET NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (teacher_id, subject_id)
);
CREATE INDEX teacher_subjects_subject_idx ON teacher_subjects (subject_id);

-- Who finished checking a test, and when. TEACHER-ONLY: student queries never select these.
ALTER TABLE attempts
  ADD COLUMN checked_by integer REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN checked_at timestamptz;
