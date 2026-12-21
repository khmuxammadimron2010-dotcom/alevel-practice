"use server";
// "Change my password": for any logged-in user (student or teacher), and for a student who has to
// choose a new password after the teacher reset theirs.
import { redirect } from "next/navigation";
import { getClientIp, getCurrentUser, homePathFor, isWaitingForApproval, startSession } from "@/lib/auth";
import { query } from "@/lib/db";
import { checkPasswordStrength, verifyPassword } from "@/lib/password";
import { storeNewPassword } from "@/lib/password-change";
import { BUSY_MESSAGE, LIMITS, clearFailures, clearFailuresLike, recordFailure, secondsBlocked, withPasswordCheckSlot } from "@/lib/rate-limit";
import type { FormState } from "./auth";

export type PasswordFormState = FormState & { success?: boolean };

const MIN_LENGTH = 8; // the same minimum as registration

function field(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "").slice(0, 200);
}

export async function changePasswordAction(_prev: PasswordFormState, formData: FormData): Promise<PasswordFormState> {
  // getCurrentUser (not requireUser): a user who MUST change their password has to be able to reach this.
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (isWaitingForApproval(user)) redirect("/waiting-approval"); // waiting / rejected / deactivated teachers can do nothing here

  const current = field(formData, "current");
  const next = field(formData, "next");
  const confirm = field(formData, "confirm");

  // Guessing the current password here is guessing the login password, so it uses the SAME
  // counters as the login form (per email and per IP): you cannot dodge the login limit by
  // trying passwords on this page, and a locked account is locked on both.
  const ip = await getClientIp();
  const emailKey = `login:email:${user.email}`;
  const ipEmailKey = `login:ip-email:${ip}:${user.email}`;
  const ipKey = `login:ip:${ip}`;
  const ipEmailWait = await secondsBlocked(ipEmailKey, LIMITS.loginPerEmail);
  if (ipEmailWait > 0) return { error: `Too many wrong passwords. Please try again in ${Math.ceil(ipEmailWait / 60)} minute(s).` };

  const [emailWait, ipWait, emailHardWait, ipHardWait] = await Promise.all([
    secondsBlocked(emailKey, LIMITS.loginPerEmail),
    secondsBlocked(ipKey, LIMITS.loginPerIp),
    secondsBlocked(emailKey, LIMITS.loginHardPerEmail), // HARD ceilings, same counters as the login form (see LIMITS)
    secondsBlocked(ipKey, LIMITS.loginHardPerIp),
  ]);

  if (!current) return { error: "Please type your current password." };
  const passwordProblem = checkPasswordStrength(next, { name: user.name, email: user.email, minLength: MIN_LENGTH });
  if (passwordProblem) return { error: passwordProblem };
  if (next !== confirm) return { error: "The two new passwords are not the same." };
  if (next === current) return { error: "Your new password must be different from the current one." };

  // A Google-only account has no password (password_hash is null): verifyPassword is then always false, so there is
  // nothing to "change" and the current-password check below refuses it like any wrong password.
  // Past a hard ceiling even the correct current password is refused, with the usual "not correct" answer, without
  // running the slow hash. The counters expire by themselves.
  if (emailHardWait > 0 || ipHardWait > 0) return { error: "Your current password is not correct." };
  const rows = await query<{ password_hash: string | null }>("SELECT password_hash FROM users WHERE id = $1", [user.id]);
  const check = await withPasswordCheckSlot(() => verifyPassword(current, rows[0]?.password_hash ?? null));
  if (check.busy) return { error: BUSY_MESSAGE };
  if (!check.value) {
    // Every failure is counted (even while the soft limit is reached) so the counters can reach the hard ceilings.
    await Promise.all([recordFailure(emailKey), recordFailure(ipEmailKey), recordFailure(ipKey)]);
    const blockedWait = Math.max(emailWait, ipWait);
    if (blockedWait > 0) return { error: `Too many wrong passwords. Please try again in ${Math.ceil(blockedWait / 60)} minute(s).` };
    return { error: "Your current password is not correct." };
  }
  await Promise.all([clearFailures(emailKey), clearFailuresLike(`login:ip-email:%:${user.email}`)]);

  // Save it. session_version goes up, so every OTHER device is logged out; this device gets a new
  // cookie straight away and stays logged in.
  const stored = await storeNewPassword(user.id, next, { mustChange: false });
  if (!stored) redirect("/login");
  await startSession(user.id, stored.sessionVersion);

  // A student who was forced to change it now continues to the site.
  if (user.mustChangePassword) redirect(homePathFor({ role: user.role, mustChangePassword: false }));
  return { success: true };
}
