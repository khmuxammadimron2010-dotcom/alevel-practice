// The rules for making a new account, shared by the email form (app/actions/auth.ts) and "Register with Google"
// (app/actions/google.ts + lib/google/complete.ts), so both ways in are exactly as strict.
//
// SECURITY: an account made here is ALWAYS a student, a teacher or an outside person (a student with no class who waits for approval). The type below is a closed union written by us; there is
// no code path that creates an admin, no code path that creates an APPROVED teacher (a new teacher is always 'pending'),
// and nothing the browser sends (role, status, teacher_status, is_admin ...) is ever read. Only the Hakimov can approve
// a teacher, from /admin/teachers.
import crypto from "node:crypto";
import { query } from "./db";
import { env } from "./env";
import { LIMITS, WINDOW_SECONDS, consumeRateLimit, recordFailure, secondsBlocked } from "./rate-limit";

export type AccountType = "student" | "teacher" | "outside";

/** The student / teacher / outside toggle. Anything that is not exactly "teacher" or "outside" is treated as a student (the stricter path). */
export function parseAccountType(value: FormDataEntryValue | null): AccountType {
  return value === "teacher" || value === "outside" ? value : "student";
}

/**
 * The contact number an outside person types: digits, spaces and + - ( ) only, 7 to 20 digits. Returns the cleaned
 * number, or null if it does not look like a phone number.
 */
export function cleanContactNumber(raw: string): string | null {
  const number = raw.trim().replace(/\s+/g, " ").slice(0, 30);
  if (!/^[+]?[\d\s().-]+$/.test(number)) return null;
  const digits = number.replace(/\D/g, "").length;
  return digits >= 7 && digits <= 20 ? number : null;
}

export const TEACHER_NOTE_MAX = 500;

/** The optional "what do you teach" note, trimmed and cut to length. Empty = no note. */
export function cleanTeacherNote(raw: string): string | null {
  const note = raw.trim().slice(0, TEACHER_NOTE_MAX);
  return note === "" ? null : note;
}

/** Compare two secrets without leaking (through timing) how many characters matched. */
export function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function waitMessage(seconds: number): string {
  return `Too many failed attempts. Please try again in ${Math.ceil(seconds / 60)} minute(s).`;
}

/**
 * Check the class access code a STUDENT must type (constant-time). A student with the real code is never locked out by
 * classmates mistyping it, while wrong codes are throttled per IP and globally. Returns an error message, or null if the code is right.
 */
export async function checkStudentAccessCode(code: string, ip: string): Promise<string | null> {
  if (safeEqual(code, env.studentAccessCode)) return null;
  const ipKey = `register:ip:${ip}`;
  const globalKey = "register:global";
  const wait = Math.max(await secondsBlocked(ipKey, LIMITS.registerPerIp), await secondsBlocked(globalKey, LIMITS.registerGlobal));
  if (wait > 0) return waitMessage(wait);
  await Promise.all([recordFailure(ipKey), recordFailure(globalKey)]);
  return "That class access code is not correct. Ask your teacher.";
}

/** Does this class exist? (Someone could send a made-up id.) */
export async function classExists(classId: number): Promise<boolean> {
  if (!Number.isInteger(classId) || classId <= 0) return false;
  return (await query("SELECT 1 FROM classes WHERE id = $1", [classId])).length > 0;
}

/**
 * Limits on how many accounts one network may create, so nobody can flood the site or the Hakimov's approval list.
 * Teachers have a much lower limit (there is no access code for them): per IP and for the whole site, per day.
 * Returns an error message, or null if allowed.
 */
export async function checkCreationLimits(type: AccountType, ip: string): Promise<string | null> {
  // Teachers and outside people have no access code, so they share the same low daily limits (each kind counted separately).
  if (type === "teacher" || type === "outside") {
    const day = 24 * 60 * 60;
    const perIp = await consumeRateLimit(`register:${type}:ip:${ip}`, LIMITS.teacherRegisterPerIp, day);
    const global = await consumeRateLimit(`register:${type}:global`, LIMITS.teacherRegisterGlobal, day);
    if (!perIp || !global) return "Too many requests were sent from this network today. Please try again tomorrow, or ask the school office.";
  }
  if (!(await consumeRateLimit(`register:ok:ip:${ip}`, LIMITS.registerSuccessPerIp, WINDOW_SECONDS))) {
    return "Too many accounts created from this network. Please try again later.";
  }
  return null;
}

export type NewAccount = {
  type: AccountType;
  name: string;
  email: string; // already lower case
  passwordHash: string | null; // null for a Google-only account
  googleSub: string | null;
  classId: number | null; // students only
  teacherNote: string | null; // teachers only
  contactNumber?: string | null; // outside people only
};

/**
 * Insert the account. A student needs a class; a teacher starts as 'pending' (never approved, never admin).
 * Returns the new id and session version, or null if that email (or Google account) already has an account.
 */
export async function createAccount(account: NewAccount): Promise<{ id: number; sessionVersion: number } | null> {
  if (account.passwordHash === null && account.googleSub === null) throw new Error("An account needs a password or a Google account.");
  const isTeacher = account.type === "teacher";
  const isOutside = account.type === "outside";
  if (account.type === "student" && account.classId === null) throw new Error("A student needs a class.");
  if (isOutside && !account.contactNumber) throw new Error("An outside person needs a contact number.");
  try {
    const rows = await query<{ id: number; session_version: number }>(
      `INSERT INTO users (email, name, password_hash, google_sub, role, teacher_status, teacher_note, class_id, is_outside, contact_number, outside_status, email_verified_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CASE WHEN $4::text IS NOT NULL THEN now() END)
       ON CONFLICT (email) DO NOTHING RETURNING id, session_version`,
      [
        account.email,
        account.name,
        account.passwordHash,
        account.googleSub,
        isTeacher ? "teacher" : "student", // the only two roles that can ever be created here (an outside person is a student with no class)
        isTeacher ? "pending" : null,
        isTeacher ? account.teacherNote : null,
        account.type === "student" ? account.classId : null,
        isOutside,
        isOutside ? account.contactNumber : null,
        isOutside ? "pending" : null, // never approved on sign-up
      ],
    );
    return rows[0] ? { id: rows[0].id, sessionVersion: rows[0].session_version } : null;
  } catch (err) {
    if ((err as { code?: string }).code === "23505") return null; // the Google account is already linked to someone
    throw err;
  }
}
