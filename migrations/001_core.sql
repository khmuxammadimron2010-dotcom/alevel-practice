-- Users and login rate limiting.

CREATE TABLE users (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         text NOT NULL UNIQUE,            -- always stored lowercase
  name          text NOT NULL,
  password_hash text NOT NULL,                   -- scrypt, see lib/password.ts
  role          text NOT NULL CHECK (role IN ('student', 'admin')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_lowercase CHECK (email = lower(email))
);

-- Failed-attempt counters used by lib/rate-limit.ts.
-- key looks like 'login:email:a@b.com' or 'login:ip:1.2.3.4'.
CREATE TABLE login_attempts (
  key          text PRIMARY KEY,
  fail_count   integer NOT NULL DEFAULT 0,
  window_start timestamptz NOT NULL DEFAULT now()
);
