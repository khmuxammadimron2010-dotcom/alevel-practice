// Reading and writing the login session in a Next.js request.
import { isIP } from "node:net";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { query } from "./db";
import { env } from "./env";
import { normalizeClientIp } from "./rate-limit";
import { SESSION_MAX_AGE_SECONDS, createSessionToken, verifySessionToken } from "./session-token";

const COOKIE_NAME = "session";

export type Role = "student" | "teacher" | "admin";
export type TeacherStatus = "pending" | "approved" | "rejected" | "deactivated";

export type CurrentUser = {
  id: number;
  email: string;
  name: string;
  role: Role;
  // Only teachers have a status (null for students and the Hakimov). Only "approved" may use the site.
  teacherStatus: TeacherStatus | null;
  // Only people from outside the school have one (null for everybody else). Only "approved" may use the site.
  outsideStatus: TeacherStatus | null;
  classId: number | null; // students always have one; teachers and the admin have none
  className: string | null;
  // true after the teacher reset the password: the user must choose a new one before using the site
  mustChangePassword: boolean;
  // epoch-ms of the user's personal picture (NULL = none); the bytes are never loaded here. pg returns bigint as a string.
  avatarVersion: number | string | null;
};

/** The Hakimov or an APPROVED teacher (a teacher sees every class and every student). */
export type StaffUser = CurrentUser;

/**
 * Put a login cookie on the response (call from a server action). The cookie carries the user's
 * session version: when the password changes the version goes up, which logs out every other device.
 */
export async function startSession(userId: number, sessionVersion: number): Promise<void> {
  const token = createSessionToken(userId, sessionVersion, env.sessionSecret);
  (await cookies()).set(COOKIE_NAME, token, {
    httpOnly: true, // JavaScript in the browser cannot read it
    sameSite: "lax",
    secure: env.cookieSecure,
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

/**
 * Log out and revoke the session server-side by bumping `session_version`, so any stolen
 * or copied cookie stops working immediately.
 */
export async function endSession(): Promise<void> {
  const store = await cookies();
  const token = store.get(COOKIE_NAME)?.value;
  const claims = verifySessionToken(token, env.sessionSecret);
  if (claims) {
    await query("UPDATE users SET session_version = session_version + 1 WHERE id = $1 AND session_version = $2", [
      claims.userId,
      claims.version,
    ]);
  }
  store.delete(COOKIE_NAME);
}

/**
 * The logged-in user, or null. We re-read the user from the database on each
 * request (one fast primary-key lookup) so a deleted account stops working
 * immediately, and so a teacher who was just approved (or switched off) is treated that way on
 * their very next page load. cache() makes the layout and the page share a single lookup.
 *
 * The cookie must also carry the user's CURRENT session version. If the password was changed
 * or reset since the cookie was made, the numbers differ and the cookie is treated as logged out.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const token = (await cookies()).get(COOKIE_NAME)?.value;
  const claims = verifySessionToken(token, env.sessionSecret);
  if (!claims) return null;
  const rows = await query<CurrentUser & { sessionVersion: number }>(
    `SELECT u.id, u.email, u.name, u.role, u.teacher_status AS "teacherStatus", u.outside_status AS "outsideStatus", u.class_id AS "classId", c.name AS "className",
            u.must_change_password AS "mustChangePassword", u.avatar_version AS "avatarVersion", u.session_version AS "sessionVersion"
       FROM users u LEFT JOIN classes c ON c.id = u.class_id
      WHERE u.id = $1`,
    [claims.userId],
  );
  const row = rows[0];
  if (!row || row.sessionVersion !== claims.version) return null;
  const { sessionVersion: _sessionVersion, ...user } = row;
  return user;
});

/**
 * A teacher who is not (or no longer) approved: waiting, rejected or deactivated. They can log in, but the only
 * things they can reach are the "Waiting for approval" page and Log out.
 */
export function isBlockedTeacher(user: Pick<CurrentUser, "role" | "teacherStatus">): boolean {
  return user.role === "teacher" && user.teacherStatus !== "approved";
}

/** A person from outside the school who is not (or no longer) approved: waiting, rejected or deactivated. */
export function isBlockedOutside(user: Pick<CurrentUser, "outsideStatus">): boolean {
  return user.outsideStatus !== null && user.outsideStatus !== "approved";
}

/** A teacher or an outside person who may not use the site yet. They only reach the "Waiting for approval" page and Log out. */
export function isWaitingForApproval(user: Pick<CurrentUser, "role" | "teacherStatus" | "outsideStatus">): boolean {
  return isBlockedTeacher(user) || isBlockedOutside(user);
}

/**
 * Logged in, but WITHOUT the "must change password" rule and WITHOUT the "teacher must be approved" rule.
 * Only the "Choose a new password" page and the "Waiting for approval" page use this (otherwise they would
 * redirect to themselves forever). Everything else: requireUser.
 */
export async function requireLoggedIn(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

/**
 * Use at the top of every page that needs a logged-in user. A user whose password was just reset
 * by the teacher is sent to choose a new one first, and a teacher who is not approved is sent to the
 * "Waiting for approval" page: because requireStudent, requireAdmin, requireTeacher and requireStaff all
 * call this, EVERY protected page enforces both rules, on the server, on every request.
 */
export async function requireUser(): Promise<CurrentUser> {
  const user = await requireLoggedIn();
  if (user.mustChangePassword) redirect("/change-password");
  if (isWaitingForApproval(user)) redirect("/waiting-approval");
  return user;
}

/**
 * For server actions and API routes that answer with data instead of redirecting: the logged-in user,
 * or null if nobody is logged in, the user still has to choose a new password, or they are a teacher
 * who is not approved.
 */
export async function getActiveUser(): Promise<CurrentUser | null> {
  const user = await getCurrentUser();
  return user && !user.mustChangePassword && !isWaitingForApproval(user) ? user : null;
}

/** Use at the top of every student page (and every student server action). Staff go to /admin. */
export async function requireStudent(): Promise<CurrentUser> {
  const user = await requireUser();
  if (user.role !== "student") redirect(homePathFor(user));
  return user;
}

/** Use at the top of every page and action only the Hakimov may use (a teacher is sent to their own home). */
export async function requireAdmin(): Promise<CurrentUser> {
  const user = await requireUser();
  if (user.role !== "admin") redirect(homePathFor(user));
  return user;
}

/** An APPROVED teacher only (not the admin, not a student). */
export async function requireTeacher(): Promise<CurrentUser> {
  const user = await requireUser();
  if (user.role !== "teacher") redirect(homePathFor(user));
  return user;
}

/**
 * The Hakimov or an APPROVED teacher. Both may see every class, student, result and attempt; what only the Hakimov may do
 * (approve teachers, create classes and subjects, reset passwords, move students ...) is guarded by requireAdmin instead.
 */
export async function requireStaff(): Promise<StaffUser> {
  const user = await requireUser();
  if (user.role !== "admin" && user.role !== "teacher") redirect(homePathFor(user));
  return user;
}

/** Where a user lands after login. */
export function homePathFor(user: Pick<CurrentUser, "role" | "mustChangePassword"> & { teacherStatus?: TeacherStatus | null; outsideStatus?: TeacherStatus | null }): string {
  if (user.mustChangePassword) return "/change-password";
  if (user.outsideStatus != null && user.outsideStatus !== "approved") return "/waiting-approval";
  if (user.role === "admin") return "/admin";
  if (user.role === "teacher") return user.teacherStatus === "approved" ? "/admin" : "/waiting-approval";
  return "/dashboard";
}

/**
 * Best guess of the visitor's IP (Railway's edge appends the client IP to x-forwarded-for).
 * Takes the rightmost valid IP so a client cannot spoof arbitrary values at the front,
 * and normalizes unparseable strings to "unknown".
 */
export async function getClientIp(): Promise<string> {
  const h = await headers();
  const forwarded = (h.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .reverse()
    .find((s) => isIP(s) !== 0);
  // IPv6 clients are grouped by their /64 network (see normalizeClientIp) so one attacker cannot get a fresh rate-limit counter per address.
  if (forwarded) return normalizeClientIp(forwarded).slice(0, 64);
  const realIp = h.get("x-real-ip")?.trim() ?? "";
  return isIP(realIp) !== 0 ? normalizeClientIp(realIp).slice(0, 64) : "unknown";
}
