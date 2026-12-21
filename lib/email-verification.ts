// Teacher email verification: a one-time link is emailed; opening it proves the person owns the address.
// Only the SHA-256 of the token is stored. A token works once and for 24 hours. A new one replaces every older one.
import crypto from "node:crypto";
import { query, withTransaction } from "./db";
import { env } from "./env";
import { sendMail } from "./mail";
import { LIMITS, consumeRateLimit } from "./rate-limit";

const TOKEN_HOURS = 24;
const sha = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

/** Make a new token for this user (older ones are deleted). Returns the plain token: it goes only into the email. */
export async function createVerificationToken(userId: number): Promise<string> {
  const token = crypto.randomBytes(32).toString("base64url");
  await withTransaction(async (client) => {
    await client.query("DELETE FROM email_verifications WHERE user_id = $1", [userId]);
    await client.query(
      "INSERT INTO email_verifications (user_id, token_hash, expires_at) VALUES ($1, $2, now() + ($3 || ' hours')::interval)",
      [userId, sha(token), String(TOKEN_HOURS)],
    );
  });
  return token;
}

/** Email the link to a teacher who is not verified yet. Never throws; returns whether the mail service took it. */
export async function sendVerificationEmail(userId: number): Promise<boolean> {
  if (!env.mailEnabled) return false;
  const rows = await query<{ email: string; name: string }>(
    "SELECT email, name FROM users WHERE id = $1 AND role = 'teacher' AND email_verified_at IS NULL",
    [userId],
  );
  if (!rows[0]) return false;
  const token = await createVerificationToken(userId);
  const link = `${env.appUrl}/verify-email?token=${encodeURIComponent(token)}`;
  const result = await sendMail(
    rows[0].email,
    "Confirm your email address",
    `Hello ${rows[0].name},\n\nPlease confirm that this is your email address by opening this link (it works once, for ${TOKEN_HOURS} hours):\n\n${link}\n\nIf you did not create a teacher account on this site, ignore this email.\n`,
  );
  return result.ok;
}

/** "Send it again": at most 3 per teacher per hour. Returns a short message for the page. */
export async function resendVerificationEmail(userId: number): Promise<string> {
  if (!env.mailEnabled) return "Email is not set up on this site yet. Please ask the school office.";
  if (!(await consumeRateLimit(`verify:send:user:${userId}`, LIMITS.verifyEmailsPerHour, 3600))) {
    return "Too many emails were sent. Please try again in an hour.";
  }
  return (await sendVerificationEmail(userId)) ? "We sent you an email. Open the link in it." : "The email could not be sent. Please try again later.";
}

/** Use a token from a link. True when it was valid and the address is now verified. */
export async function verifyToken(token: string): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return false;
  return withTransaction(async (client) => {
    const used = await client.query<{ user_id: number }>(
      "UPDATE email_verifications SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id",
      [sha(token)],
    );
    if (!used.rows[0]) return false;
    await client.query("UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1", [used.rows[0].user_id]);
    return true;
  });
}
