// Reading and writing the login session in a Next.js request.
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { query } from "./db";
import { env } from "./env";
import { SESSION_MAX_AGE_SECONDS, createSessionToken, verifySessionToken } from "./session-token";

const COOKIE_NAME = "session";

export type CurrentUser = {
  id: number;
  email: string;
  name: string;
  role: "student" | "admin";
  classId: number | null; // students always have one; the admin has none
  className: string | null;
};

/** Put a login cookie on the response (call from a server action). */
export async function startSession(userId: number): Promise<void> {
  const token = createSessionToken(userId, env.sessionSecret);
  (await cookies()).set(COOKIE_NAME, token, {
    httpOnly: true, // JavaScript in the browser cannot read it
    sameSite: "lax",
    secure: env.cookieSecure,
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export async function endSession(): Promise<void> {
  (await cookies()).delete(COOKIE_NAME);
}

/**
 * The logged-in user, or null. We re-read the user from the database on each
 * request (one fast primary-key lookup) so a deleted account stops working
 * immediately. cache() makes the layout and the page share a single lookup.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const token = (await cookies()).get(COOKIE_NAME)?.value;
  const userId = verifySessionToken(token, env.sessionSecret);
  if (!userId) return null;
  const rows = await query<CurrentUser>(
    `SELECT u.id, u.email, u.name, u.role, u.class_id AS "classId", c.name AS "className"
       FROM users u LEFT JOIN classes c ON c.id = u.class_id
      WHERE u.id = $1`,
    [userId],
  );
  return rows[0] ?? null;
});

/** Use at the top of every page that needs a logged-in user. */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

/** Use at the top of every admin page (and every admin server action). */
export async function requireAdmin(): Promise<CurrentUser> {
  const user = await requireUser();
  if (user.role !== "admin") redirect("/dashboard");
  return user;
}

/** Where a user lands after login. */
export function homePathFor(user: Pick<CurrentUser, "role">): string {
  return user.role === "admin" ? "/admin" : "/dashboard";
}

/** Best guess of the visitor's IP (Railway puts it in x-forwarded-for). Used only for rate limiting. */
export async function getClientIp(): Promise<string> {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (forwarded || h.get("x-real-ip") || "unknown").slice(0, 64);
}
