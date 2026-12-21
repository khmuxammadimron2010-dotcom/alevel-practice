"use server";
// Server actions for register / login / logout. They run on the server only.
import { redirect } from "next/navigation";
import { query } from "@/lib/db";
import { endSession, getClientIp, homePathFor, startSession, type TeacherStatus } from "@/lib/auth";
import { sendVerificationEmail } from "@/lib/email-verification";
import { checkPasswordStrength, hashPassword, verifyPassword } from "@/lib/password";
import { BUSY_MESSAGE, LIMITS, clearFailures, readCounters, recordFailure, waitFor, withPasswordCheckSlot } from "@/lib/rate-limit";
import { checkCreationLimits, checkStudentAccessCode, classExists, cleanContactNumber, cleanTeacherNote, createAccount, parseAccountType, waitMessage } from "@/lib/registration";

// What the forms get back. `values` lets us refill the fields after an error
// (React clears uncontrolled inputs after a form action).
export type FormState = { error?: string; values?: Record<string, string> };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function text(formData: FormData, field: string, maxLength: number): string {
  return String(formData.get(field) ?? "").slice(0, maxLength);
}

export async function loginAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const email = text(formData, "email", 200).trim().toLowerCase();
  const password = text(formData, "password", 200);
  const values = { email };
  if (!email || !password) return { error: "Please enter your email and password.", values };

  // Per-(IP, email) blocks brute-force from one machine without letting a classmate lock someone
  // out on another machine. Global email and per-IP counters block further *failed* guesses so
  // neither a distributed attacker nor one student on a shared school IP can lock out real users.
  const ip = await getClientIp();
  const emailKey = `login:email:${email}`;
  const ipEmailKey = `login:ip-email:${ip}:${email}`;
  const ipKey = `login:ip:${ip}`;
  // The rate-limit counters (all three in one query) and the account lookup do not depend on each other, so they run
  // at the same time: two queries, one wait for the database. A per-(IP, email) block is reported before any password
  // work is done.
  const [counters, rows] = await Promise.all([
    readCounters([ipEmailKey, emailKey, ipKey]),
    query<{
      id: number;
      password_hash: string | null; // null = an account that signs in with Google only
      role: "student" | "teacher" | "admin";
      teacher_status: TeacherStatus | null;
      outside_status: TeacherStatus | null;
      session_version: number;
      must_change_password: boolean;
    }>("SELECT id, password_hash, role, teacher_status, outside_status, session_version, must_change_password FROM users WHERE email = $1", [email]),
  ]);
  const ipEmailWait = waitFor(counters.get(ipEmailKey), LIMITS.loginPerEmail);
  const emailWait = waitFor(counters.get(emailKey), LIMITS.loginPerEmail);
  const ipWait = waitFor(counters.get(ipKey), LIMITS.loginPerIp);
  // HARD ceilings: the same counters, much higher numbers (see LIMITS).
  const emailHardWait = waitFor(counters.get(emailKey), LIMITS.loginHardPerEmail);
  const ipHardWait = waitFor(counters.get(ipKey), LIMITS.loginHardPerIp);
  // Past a hard ceiling even the correct password is refused, with the SAME generic answer, and the slow password hash is
  // NOT run (a flood of made-up emails from one address must not burn the CPU). The counters expire by themselves.
  if (emailHardWait > 0 || ipHardWait > 0) return { error: "Wrong email or password.", values };
  if (ipEmailWait > 0) return { error: waitMessage(ipEmailWait), values };

  const user = rows[0];
  // verifyPassword does the same amount of work even when the user doesn't exist, and it is ALWAYS false for an account
  // with no password (a Google-only account can never be logged into with a password, whatever is typed).
  // Only a limited number of these slow checks run at once; beyond that the visitor is told to try again in a moment.
  const check = await withPasswordCheckSlot(() => verifyPassword(password, user?.password_hash ?? null));
  if (check.busy) return { error: BUSY_MESSAGE, values };
  if (!user || !check.value) {
    // Every failure is counted, even while the soft limit is already reached, so the counters can reach the hard ceilings.
    // (A counter's window starts at its first failure and is never extended, so counting more does not lengthen a wait.)
    await Promise.all([recordFailure(emailKey), recordFailure(ipEmailKey), recordFailure(ipKey)]);
    const blockedWait = Math.max(emailWait, ipWait);
    if (blockedWait > 0) return { error: waitMessage(blockedWait), values };
    return { error: "Wrong email or password.", values };
  }

  // Forget this person's failures. Most logins have none, so then nothing is sent to the database at all.
  // (A wrong guess that arrives while this password is being checked stays counted.)
  await Promise.all([emailKey, ipEmailKey].filter((key) => counters.has(key)).map((key) => clearFailures(key)));
  await startSession(user.id, user.session_version);
  // After a teacher reset this goes straight to "Choose a new password"; a teacher who is not approved goes to "Waiting for approval".
  redirect(homePathFor({ role: user.role, mustChangePassword: user.must_change_password, teacherStatus: user.teacher_status, outsideStatus: user.outside_status }));
}

/**
 * Register with an email and a password, as a student or as a teacher.
 *  - student: name, email, password, class and the class access code (as before).
 *  - outside: name, email, password and a contact number. No class, no access code; the account starts PENDING until the Hakimov approves it.
 *  - teacher: name, email, password and an optional note. No access code, so teachers have a low per-IP limit, and the
 *    account starts as PENDING: it can use nothing until the Hakimov approves it.
 * Only the "accountType" field is read to choose between the two; any role / status / admin field the browser adds is ignored.
 */
export async function registerAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const accountType = parseAccountType(formData.get("accountType"));
  const name = text(formData, "name", 80).trim();
  const email = text(formData, "email", 200).trim().toLowerCase();
  const password = text(formData, "password", 200);
  const code = text(formData, "code", 200).trim();
  const classId = Number(text(formData, "classId", 10));
  const note = text(formData, "note", 600);
  const contactRaw = text(formData, "contactNumber", 40);
  const values = { accountType, name, email, classId: Number.isInteger(classId) ? String(classId) : "", note, contactNumber: contactRaw };

  if (!name) return { error: "Please enter your name.", values };
  if (accountType === "student" && (!Number.isInteger(classId) || classId <= 0)) return { error: "Please tick your class.", values };
  const contactNumber = accountType === "outside" ? cleanContactNumber(contactRaw) : null;
  if (accountType === "outside" && !contactNumber) return { error: "Please enter your contact number (7 to 20 digits, for example +998 90 123 45 67).", values };
  if (!EMAIL_PATTERN.test(email)) return { error: "Please enter a valid email address.", values };
  const passwordProblem = checkPasswordStrength(password, { name, email });
  if (passwordProblem) return { error: passwordProblem, values };

  const ip = await getClientIp();
  if (accountType === "student") {
    // Check the class access code first (constant-time): a student with the real code is never locked out by
    // classmates mistyping it, while wrong codes are throttled per-IP and globally.
    const codeProblem = await checkStudentAccessCode(code, ip);
    if (codeProblem) return { error: codeProblem, values };
    // The ticked class must really exist (someone could send a made-up id).
    if (!(await classExists(classId))) return { error: "Please tick one of the listed classes.", values };
  }

  const limitProblem = await checkCreationLimits(accountType, ip);
  if (limitProblem) return { error: limitProblem, values };

  const created = await createAccount({
    type: accountType,
    name,
    email,
    passwordHash: await hashPassword(password),
    googleSub: null,
    classId: accountType === "student" ? classId : null,
    teacherNote: accountType === "teacher" ? cleanTeacherNote(note) : null,
    contactNumber,
  });
  if (!created) return { error: "An account with that email already exists. Try logging in instead.", values };

  if (accountType === "teacher") await sendVerificationEmail(created.id).catch(() => false); // best effort: they can ask again on the waiting page
  await startSession(created.id, created.sessionVersion);
  // A student goes to their tests; a new teacher is PENDING and goes to "Waiting for approval".
  redirect(homePathFor({ role: accountType === "teacher" ? "teacher" : "student", mustChangePassword: false, teacherStatus: accountType === "teacher" ? "pending" : null, outsideStatus: accountType === "outside" ? "pending" : null }));
}

export async function logoutAction(): Promise<void> {
  await endSession();
  redirect("/login");
}

export async function logoutEverywhereAction(): Promise<void> {
  await endSession();
  redirect("/login");
}
