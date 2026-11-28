// Saving a new password. Shared by "change my password" and "teacher resets a password".
// The password is hashed with the same scrypt helper as at registration; the plain text is never
// stored and never logged.
import { query } from "./db";
import { hashPassword } from "./password";

export type StoredPassword = { sessionVersion: number; name: string; email: string };

/**
 * Store a new password for one user.
 *  - mustChange: true after a teacher reset (the user must choose their own password next).
 *  - onlyRole:   if given, the user must have this role, otherwise nothing changes (so the
 *                teacher's reset button can never touch the admin account).
 * session_version goes up by one in the same statement, so every login cookie made before now
 * (on any device) stops working. Returns the NEW version, or null if no user matched.
 */
export async function storeNewPassword(
  userId: number,
  newPassword: string,
  options: { mustChange: boolean; onlyRole?: "student" | "admin" },
): Promise<StoredPassword | null> {
  const hash = await hashPassword(newPassword);
  const rows = await query<StoredPassword>(
    `UPDATE users
        SET password_hash = $2, must_change_password = $3, session_version = session_version + 1
      WHERE id = $1 AND ($4::text IS NULL OR role = $4)
      RETURNING session_version AS "sessionVersion", name, email`,
    [userId, hash, options.mustChange, options.onlyRole ?? null],
  );
  return rows[0] ?? null;
}
