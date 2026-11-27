// Database-backed rate limiting for failed logins / wrong access codes.
// It lives in Postgres (table login_attempts) so it survives restarts and
// works even if you later run more than one server.
import { query } from "./db";

export const WINDOW_SECONDS = 15 * 60; // counters reset 15 minutes after the first failure

// Limits (failed attempts per 15 minutes):
export const LIMITS = {
  loginPerEmail: 8, // protects one account from password guessing
  // Deliberately high: a whole class often shares ONE school IP address, and we
  // must not lock out 30 students because a few of them mistyped their password.
  loginPerIp: 150,
  registerPerIp: 60, // wrong class access codes
};

/** How many seconds until this key may try again (0 = not blocked). */
export async function secondsBlocked(key: string, maxFails: number): Promise<number> {
  const rows = await query<{ fail_count: number; seconds_left: number }>(
    `SELECT fail_count,
            EXTRACT(EPOCH FROM (window_start + make_interval(secs => $2) - now()))::int AS seconds_left
       FROM login_attempts WHERE key = $1`,
    [key, WINDOW_SECONDS],
  );
  const row = rows[0];
  if (!row || row.seconds_left <= 0 || row.fail_count < maxFails) return 0;
  return row.seconds_left;
}

/** Count one failure. Starts a fresh window if the old one has expired. */
export async function recordFailure(key: string): Promise<void> {
  await query(
    `INSERT INTO login_attempts (key, fail_count, window_start) VALUES ($1, 1, now())
     ON CONFLICT (key) DO UPDATE SET
       fail_count   = CASE WHEN login_attempts.window_start < now() - make_interval(secs => $2)
                           THEN 1 ELSE login_attempts.fail_count + 1 END,
       window_start = CASE WHEN login_attempts.window_start < now() - make_interval(secs => $2)
                           THEN now() ELSE login_attempts.window_start END`,
    [key, WINDOW_SECONDS],
  );
}

/** Forget failures (called after a successful login). */
export async function clearFailures(key: string): Promise<void> {
  await query("DELETE FROM login_attempts WHERE key = $1", [key]);
}

/** Housekeeping: drop counters from old windows. Run at startup. */
export async function cleanupOldAttempts(): Promise<void> {
  await query("DELETE FROM login_attempts WHERE window_start < now() - interval '1 day'");
}
