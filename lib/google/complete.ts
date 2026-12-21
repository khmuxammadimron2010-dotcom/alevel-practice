// Starting and finishing a Google sign-in.
//
// START: we make a random `state`, `nonce` and PKCE verifier and keep them in the table oauth_states (on OUR server, valid for
// 10 minutes, usable once). For "Register with Google" the choices already made and checked (student/teacher, class, and that
// the class access code was right) are kept in the same row, so they survive the trip to Google and cannot be changed on the way.
// The browser only gets the `state` back in a short-lived httpOnly cookie, which must match the `state` Google returns
// (this stops someone pushing their own sign-in into another person's browser).
//
// FINISH: `completeGoogleSignIn` burns the state row, exchanges the code, verifies the ID token completely (oauth.ts), and then
// either signs an existing account in (linking the Google id the first time) or creates a new student / pending teacher. It
// returns where to send the browser and (on success) which session to start. Google never signs anyone into the admin account.
import { cookies } from "next/headers";
import { homePathFor } from "../auth";
import { query } from "../db";
import { env } from "../env";
import { LIMITS, WINDOW_SECONDS, consumeRateLimit } from "../rate-limit";
import { checkCreationLimits, classExists, createAccount, safeEqual, type AccountType } from "../registration";
import { GoogleSignInError, buildAuthUrl, exchangeCodeForIdToken, randomToken, verifyIdToken, type GoogleProfile } from "./oauth";

export const STATE_COOKIE = "g_oauth";
const STATE_TTL_SECONDS = 10 * 60;

export type StartInput = { mode: "login" } | { mode: "register"; accountType: AccountType; classId: number | null; teacherNote: string | null; contactNumber: string | null };

/** Save the state on the server, put the matching short-lived cookie on the response, and return Google's address to go to. */
export async function startGoogleSignIn(input: StartInput, ip: string): Promise<string> {
  if (!env.googleEnabled) throw new GoogleSignInError("off");
  if (!(await consumeRateLimit(`google:start:ip:${ip}`, LIMITS.googleStartPerIp, WINDOW_SECONDS))) throw new GoogleSignInError("busy");

  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken(48); // 64 characters (PKCE allows 43 to 128)
  await query("DELETE FROM oauth_states WHERE expires_at < now()"); // housekeeping
  await query(
    `INSERT INTO oauth_states (state, code_verifier, nonce, mode, account_type, class_id, teacher_note, contact_number, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(secs => $9))`,
    [
      state,
      verifier,
      nonce,
      input.mode,
      input.mode === "register" ? input.accountType : null,
      input.mode === "register" ? input.classId : null,
      input.mode === "register" ? input.teacherNote : null,
      input.mode === "register" ? input.contactNumber : null,
      STATE_TTL_SECONDS,
    ],
  );
  (await cookies()).set(STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax", // Lax: the cookie is sent when Google sends the person back to us
    secure: env.cookieSecure,
    path: "/auth/google",
    maxAge: STATE_TTL_SECONDS,
  });
  return buildAuthUrl({ state, nonce, verifier });
}

type StateRow = { mode: "login" | "register"; code_verifier: string; nonce: string; account_type: AccountType | null; class_id: number | null; teacher_note: string | null; contact_number: string | null };

/** Use up a state: it works once, and only while it has not expired. */
async function takeState(state: string): Promise<StateRow | null> {
  const rows = await query<StateRow>(
    `DELETE FROM oauth_states WHERE state = $1 AND expires_at > now()
     RETURNING mode, code_verifier, nonce, account_type, class_id, teacher_note, contact_number`,
    [state.slice(0, 200)],
  );
  return rows[0] ?? null;
}

export type Completion = { to: string; session?: { userId: number; version: number } };

const back = (mode: "login" | "register", code: string): Completion => ({ to: `/${mode}?google=${code}` });

export async function completeGoogleSignIn(input: {
  code: string | null;
  state: string | null;
  error: string | null;
  stateCookie: string | undefined;
  ip: string;
}): Promise<Completion> {
  if (!env.googleEnabled) return back("login", "off");
  let mode: "login" | "register" = "login";
  try {
    if (!input.state) throw new GoogleSignInError("state");
    const row = await takeState(input.state); // burned right away, even if something below fails
    if (row) mode = row.mode;
    // The person pressed Cancel at Google, or Google reported a problem.
    if (input.error) throw new GoogleSignInError(input.error === "access_denied" ? "cancelled" : "failed");
    // The state must be one we made, still valid, and the very one this browser was given.
    if (!row || !input.stateCookie || !safeEqual(input.stateCookie, input.state) || !input.code) throw new GoogleSignInError("state");
    if (!(await consumeRateLimit(`google:callback:ip:${input.ip}`, LIMITS.googleCallbackPerIp, WINDOW_SECONDS))) throw new GoogleSignInError("busy");

    const idToken = await exchangeCodeForIdToken(input.code.slice(0, 2000), row.code_verifier);
    const profile = await verifyIdToken(idToken, row.nonce);
    return row.mode === "login" ? await finishLogin(profile) : await finishRegister(profile, row, input.ip);
  } catch (err) {
    // "No account with that email yet" sends the person to the REGISTER page (they chose "log in", but need an account first).
    if (err instanceof GoogleSignInError) return back(err.code === "noaccount" ? "register" : mode, err.code);
    console.error("[google] sign-in failed:", (err as Error).message); // never log tokens or codes
    return back(mode, "failed");
  }
}

async function finishLogin(profile: GoogleProfile): Promise<Completion> {
  type Row = { id: number; role: "student" | "teacher" | "admin"; google_sub: string | null; session_version: number; must_change_password: boolean; teacher_status: "pending" | "approved" | "rejected" | "deactivated" | null; outside_status: "pending" | "approved" | "rejected" | "deactivated" | null };
  let user = (await query<Row>("SELECT id, role, google_sub, session_version, must_change_password, teacher_status, outside_status FROM users WHERE google_sub = $1", [profile.sub]))[0];
  if (!user) user = (await query<Row>("SELECT id, role, google_sub, session_version, must_change_password, teacher_status, outside_status FROM users WHERE email = $1", [profile.email]))[0];
  if (!user) throw new GoogleSignInError("noaccount"); // the person must register first (with the class code, if a student)
  if (user.role === "admin") throw new GoogleSignInError("admin"); // checked BEFORE anything is linked
  if (user.google_sub && user.google_sub !== profile.sub) throw new GoogleSignInError("mismatch");

  if (!user.google_sub) {
    // First Google sign-in for this account: remember the Google id (only if none is linked yet).
    // The account may have been created by SOMEONE ELSE who typed this email and chose a password (nobody proved the email then).
    // Google has now proved the real owner, so in the SAME statement we throw away everything the earlier creator holds:
    //  - password_hash = NULL: the old password stops working (the account becomes Google-only),
    //  - session_version + 1: every old cookie stops working (the cookie we start below uses the NEW version),
    //  - must_change_password = false: a pending "choose a new password" step could never be finished without a password.
    // This runs only while google_sub IS NULL, so a later Google login (the id is already linked) clears nothing again.
    let linked: { session_version: number }[];
    try {
      linked = await query<{ session_version: number }>(
        `UPDATE users
            SET google_sub = $1, password_hash = NULL, must_change_password = false, session_version = session_version + 1,
                email_verified_at = COALESCE(email_verified_at, now())
          WHERE id = $2 AND google_sub IS NULL AND role <> 'admin'
          RETURNING session_version`,
        [profile.sub, user.id],
      );
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw new GoogleSignInError("mismatch"); // that Google id belongs to another account
      throw err;
    }
    // No row: someone linked this account a moment ago (a double click). Only the SAME Google id may carry on.
    if (linked.length === 0) {
      const again = (await query<{ session_version: number }>("SELECT session_version FROM users WHERE id = $1 AND google_sub = $2", [user.id, profile.sub]))[0];
      if (!again) throw new GoogleSignInError("mismatch");
      linked = [again];
    }
    user = { ...user, google_sub: profile.sub, session_version: linked[0].session_version, must_change_password: false };
  }
  return {
    to: homePathFor({ role: user.role, mustChangePassword: user.must_change_password, teacherStatus: user.teacher_status, outsideStatus: user.outside_status }),
    session: { userId: user.id, version: user.session_version },
  };
}

async function finishRegister(profile: GoogleProfile, row: StateRow, ip: string): Promise<Completion> {
  if (profile.email === env.adminEmail) throw new GoogleSignInError("admin"); // nobody registers as the Hakimov
  const type = row.account_type;
  if (type !== "student" && type !== "teacher" && type !== "outside") throw new GoogleSignInError("state");
  if (type === "student" && (row.class_id === null || !(await classExists(row.class_id)))) throw new GoogleSignInError("state");

  const taken = await query("SELECT 1 FROM users WHERE email = $1 OR google_sub = $2", [profile.email, profile.sub]);
  if (taken.length > 0) throw new GoogleSignInError("exists");
  if (await checkCreationLimits(type, ip)) throw new GoogleSignInError("busy");

  const created = await createAccount({
    type,
    name: profile.name,
    email: profile.email,
    passwordHash: null, // a Google-only account has no password
    googleSub: profile.sub,
    classId: type === "student" ? row.class_id : null,
    teacherNote: type === "teacher" ? row.teacher_note : null,
    contactNumber: type === "outside" ? row.contact_number : null,
  });
  if (!created) throw new GoogleSignInError("exists");
  return {
    to: homePathFor({ role: type === "teacher" ? "teacher" : "student", mustChangePassword: false, teacherStatus: type === "teacher" ? "pending" : null, outsideStatus: type === "outside" ? "pending" : null }),
    session: { userId: created.id, version: created.sessionVersion },
  };
}
