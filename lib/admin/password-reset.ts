// The teacher resets a student's password. Admin code: only call it after requireAdmin().
import crypto from "node:crypto";
import { storeNewPassword } from "../password-change";
import { clearFailures, clearFailuresLike } from "../rate-limit";

// Easy to read out loud and to type: no look-alike characters. Left out on purpose:
//   i l o (look like 1 and 0)   and the digits 0 and 1 (look like O and l)
const LETTERS = "abcdefghjkmnpqrstuvwxyz";
const DIGITS = "23456789";
const ALPHABET = LETTERS + DIGITS; // 31 characters

/**
 * A random temporary password such as "k7mq-x2tr-9bnc": 12 random characters in three groups
 * of four, joined by hyphens (14 characters in all). crypto.randomInt picks every character
 * without bias, so the password cannot be guessed from the previous one.
 */
export function generateTemporaryPassword(): string {
  const group = () => Array.from({ length: 4 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
  return `${group()}-${group()}-${group()}`;
}

export type ResetResult = { tempPassword: string; name: string; email: string };

/**
 * Give a STUDENT a new random temporary password and make them choose their own at the next login.
 *  - Only students can be reset here (the teacher's own password is changed on the Change password page).
 *  - The old password stops working, and every device the student was logged in on is logged out.
 *  - If the student had been locked out by too many wrong passwords, the lock is lifted too.
 * Returns the temporary password so the caller can show it to the teacher ONCE; it is stored only
 * as a hash. Returns null if there is no such student.
 */
export async function resetStudentPassword(studentId: number): Promise<ResetResult | null> {
  const tempPassword = generateTemporaryPassword();
  const stored = await storeNewPassword(studentId, tempPassword, { mustChange: true, onlyRole: "student" });
  if (!stored) return null;
  await clearFailures(`login:email:${stored.email}`);
  await clearFailuresLike(`login:ip-email:%:${stored.email}`);
  return { tempPassword, name: stored.name, email: stored.email };
}
