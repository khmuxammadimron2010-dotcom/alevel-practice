-- Email verification for teachers (a teacher's email was never proved before, only Google proved it).
-- users.email_verified_at: when the owner of the address proved it (NULL = not proved). Students are not asked.
-- email_verifications: one-time links sent by email. Only the SHA-256 of the token is stored, never the token itself.
ALTER TABLE users ADD COLUMN email_verified_at timestamptz;

CREATE TABLE email_verifications (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_verifications_user_idx ON email_verifications (user_id);

-- Everybody who already got in by a proved route stays verified: Google accounts, and teachers who are already approved
-- (the Hakimov vouched for them). Waiting, rejected and deactivated password teachers must verify.
UPDATE users SET email_verified_at = now() WHERE google_sub IS NOT NULL OR role = 'admin' OR (role = 'teacher' AND teacher_status = 'approved');
