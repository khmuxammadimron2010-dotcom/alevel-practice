-- Password reset and "log out everywhere".
--
-- must_change_password: true after the teacher resets a password. The student can log in with the
--   temporary password but is sent to "Choose a new password" until they set one.
-- session_version: written into the signed login cookie. Changing or resetting a password adds 1,
--   so every cookie made before that (on any other device) stops working. Existing users start at 0.
ALTER TABLE users ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN session_version integer NOT NULL DEFAULT 0;
