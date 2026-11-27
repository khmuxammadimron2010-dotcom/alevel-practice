"use server";
// Server actions for register / login / logout. They run on the server only.
import { redirect } from "next/navigation";
import crypto from "node:crypto";
import { query } from "@/lib/db";
import { env } from "@/lib/env";
import { endSession, getClientIp, homePathFor, startSession } from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/password";
import { LIMITS, clearFailures, recordFailure, secondsBlocked } from "@/lib/rate-limit";

// What the forms get back. `values` lets us refill the fields after an error
// (React clears uncontrolled inputs after a form action).
export type FormState = { error?: string; values?: Record<string, string> };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function text(formData: FormData, field: string, maxLength: number): string {
  return String(formData.get(field) ?? "").slice(0, maxLength);
}

function waitMessage(seconds: number): string {
  return `Too many failed attempts. Please try again in ${Math.ceil(seconds / 60)} minute(s).`;
}

/** Compare two secrets without leaking (through timing) how many characters matched. */
function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export async function loginAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const email = text(formData, "email", 200).trim().toLowerCase();
  const password = text(formData, "password", 200);
  const values = { email };
  if (!email || !password) return { error: "Please enter your email and password.", values };

  // Two counters: one per account (stops password guessing) and one per IP
  // (stops one machine trying many accounts). A temporary lock on an account
  // after repeated wrong passwords is a normal trade-off.
  const ip = await getClientIp();
  const emailKey = `login:email:${email}`;
  const ipKey = `login:ip:${ip}`;
  const wait = Math.max(
    await secondsBlocked(emailKey, LIMITS.loginPerEmail),
    await secondsBlocked(ipKey, LIMITS.loginPerIp),
  );
  if (wait > 0) return { error: waitMessage(wait), values };

  const rows = await query<{ id: number; password_hash: string; role: "student" | "admin" }>(
    "SELECT id, password_hash, role FROM users WHERE email = $1",
    [email],
  );
  const user = rows[0];
  // verifyPassword does the same amount of work even when the user doesn't exist.
  const ok = await verifyPassword(password, user?.password_hash ?? null);
  if (!user || !ok) {
    await recordFailure(emailKey);
    await recordFailure(ipKey);
    return { error: "Wrong email or password.", values };
  }

  await clearFailures(emailKey);
  await startSession(user.id);
  redirect(homePathFor(user));
}

export async function registerAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const name = text(formData, "name", 80).trim();
  const email = text(formData, "email", 200).trim().toLowerCase();
  const password = text(formData, "password", 200);
  const code = text(formData, "code", 200).trim();
  const classId = Number(text(formData, "classId", 10));
  const values = { name, email, classId: String(classId) };

  if (!name) return { error: "Please enter your name.", values };
  if (!Number.isInteger(classId) || classId <= 0) return { error: "Please tick your class.", values };
  if (!EMAIL_PATTERN.test(email)) return { error: "Please enter a valid email address.", values };
  if (password.length < 8) return { error: "Your password must be at least 8 characters.", values };

  // The class access code gate. Wrong guesses are counted per IP.
  const ipKey = `register:ip:${await getClientIp()}`;
  const wait = await secondsBlocked(ipKey, LIMITS.registerPerIp);
  if (wait > 0) return { error: waitMessage(wait), values };
  if (!safeEqual(code, env.studentAccessCode)) {
    await recordFailure(ipKey);
    return { error: "That class access code is not correct. Ask your teacher.", values };
  }

  // The ticked class must really exist (someone could send a made-up id).
  const classRows = await query("SELECT 1 FROM classes WHERE id = $1", [classId]);
  if (classRows.length === 0) return { error: "Please tick one of the listed classes.", values };

  const hash = await hashPassword(password);
  const created = await query<{ id: number }>(
    `INSERT INTO users (email, name, password_hash, role, class_id) VALUES ($1, $2, $3, 'student', $4)
     ON CONFLICT (email) DO NOTHING RETURNING id`,
    [email, name, hash, classId],
  );
  if (created.length === 0) {
    return { error: "An account with that email already exists. Try logging in instead.", values };
  }

  await startSession(created[0].id);
  redirect("/dashboard");
}

export async function logoutAction(): Promise<void> {
  await endSession();
  redirect("/login");
}
