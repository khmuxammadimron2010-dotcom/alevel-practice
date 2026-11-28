-- Teacher accounts (with approval by the Main Admin) and Google sign-in.
--
-- Roles are now student | teacher | admin. There is still only ONE admin (created from ADMIN_EMAIL / ADMIN_PASSWORD).
-- A teacher has a status the Main Admin controls: pending -> approved | rejected, and an approved teacher can be
-- 'deactivated'. Only an APPROVED teacher can use the site (checked on the server for every page and action).
-- Existing users are untouched: students stay students, the admin stays admin, and their teacher_status stays NULL.

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('student', 'teacher', 'admin'));

ALTER TABLE users ADD COLUMN teacher_status text;            -- NULL for students and the admin
ALTER TABLE users ADD COLUMN teacher_note text;              -- "what do you teach / which school", read by the Main Admin
ALTER TABLE users ADD COLUMN teacher_status_changed_at timestamptz;
ALTER TABLE users ADD COLUMN teacher_status_changed_by integer REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE users ADD CONSTRAINT users_teacher_status_check
  CHECK (teacher_status IN ('pending', 'approved', 'rejected', 'deactivated'));
-- A teacher ALWAYS has a status and nobody else ever has one, so "role = teacher" can never slip through
-- without an approval state (and a status can never be put on a student or the admin).
ALTER TABLE users ADD CONSTRAINT users_teacher_status_matches_role
  CHECK ((role = 'teacher') = (teacher_status IS NOT NULL));
ALTER TABLE users ADD CONSTRAINT users_teacher_note_length CHECK (teacher_note IS NULL OR length(teacher_note) <= 500);

-- The Main Admin's "teachers waiting" list.
CREATE INDEX users_pending_teachers_idx ON users (created_at) WHERE role = 'teacher' AND teacher_status = 'pending';

-- Which classes each teacher may see. A teacher sees ONLY these classes and their students.
CREATE TABLE teacher_classes (
  teacher_id  integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  class_id    integer NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (teacher_id, class_id)
);
CREATE INDEX teacher_classes_class_idx ON teacher_classes (class_id);

-- Google sign-in: the Google account id ("sub") is stored once the account is linked. Unique, but many accounts have none.
ALTER TABLE users ADD COLUMN google_sub text;
CREATE UNIQUE INDEX users_google_sub_key ON users (google_sub) WHERE google_sub IS NOT NULL;

-- A Google-only account has no password. Password login refuses an account with no password hash.
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
-- ...but every account must have SOME way to sign in.
ALTER TABLE users ADD CONSTRAINT users_has_a_way_to_sign_in CHECK (password_hash IS NOT NULL OR google_sub IS NOT NULL);

-- One row per Google sign-in that has been STARTED and not finished yet (kept on the server, not in the browser).
-- It holds what must survive the trip to Google and back: the PKCE secret, the nonce, and for "register with Google" the
-- choices already made and checked on our side (student/teacher, class, and that the class access code was right).
-- A row is single-use (deleted when Google returns) and expires after 10 minutes.
CREATE TABLE oauth_states (
  state         text PRIMARY KEY,                          -- random, also sent to Google and kept in a short-lived cookie
  code_verifier text NOT NULL,                             -- PKCE secret
  nonce         text NOT NULL,                             -- must come back inside Google's ID token
  mode          text NOT NULL CHECK (mode IN ('login', 'register')),
  account_type  text CHECK (account_type IN ('student', 'teacher')),
  class_id      integer REFERENCES classes(id) ON DELETE CASCADE,
  teacher_note  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE INDEX oauth_states_expires_idx ON oauth_states (expires_at);
