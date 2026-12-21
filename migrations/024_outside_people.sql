-- People from OUTSIDE the school can register too. They are students (role 'student') with no class, they give a contact
-- number, and they can use nothing until the Hakimov approves them (outside_status, same words as teacher_status).
-- Normal students and teachers keep is_outside = false and outside_status = NULL, so nothing about them changes.
ALTER TABLE users ADD COLUMN is_outside boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN contact_number text;
ALTER TABLE users ADD COLUMN outside_status text;
ALTER TABLE users ADD COLUMN outside_status_changed_at timestamptz;
ALTER TABLE users ADD COLUMN outside_status_changed_by integer REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD CONSTRAINT users_outside_status_check
  CHECK (outside_status IN ('pending', 'approved', 'rejected', 'deactivated'));
-- An outside person always has a status; nobody else has one.
ALTER TABLE users ADD CONSTRAINT users_outside_status_matches
  CHECK (is_outside = (outside_status IS NOT NULL) AND (NOT is_outside OR role = 'student'));
CREATE INDEX users_pending_outside_idx ON users (created_at) WHERE is_outside AND outside_status = 'pending';

-- Every school student still needs a class; an outside person does not.
ALTER TABLE users DROP CONSTRAINT users_student_has_class;
ALTER TABLE users ADD CONSTRAINT users_student_has_class
  CHECK (role <> 'student' OR class_id IS NOT NULL OR is_outside) NOT VALID;

-- "Register with Google" remembers the choices (and now the contact number) while the person is at Google.
ALTER TABLE oauth_states DROP CONSTRAINT IF EXISTS oauth_states_account_type_check;
ALTER TABLE oauth_states ADD CONSTRAINT oauth_states_account_type_check CHECK (account_type IN ('student', 'teacher', 'outside'));
ALTER TABLE oauth_states ADD COLUMN contact_number text;
