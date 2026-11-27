// Signed session tokens (no database table needed).
// Token format:  <userId>.<expiresAtSeconds>.<signature>
// The signature is an HMAC of the first two parts using SESSION_SECRET, so the
// browser cannot change the user id or the expiry without us noticing.
import crypto from "node:crypto";

export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // stay logged in for 7 days

function sign(payload: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(`v1.${payload}`).digest("base64url");
}

export function createSessionToken(
  userId: number,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const payload = `${userId}.${nowSeconds + SESSION_MAX_AGE_SECONDS}`;
  return `${payload}.${sign(payload, secret)}`;
}

/** Returns the user id if the token is genuine and not expired, otherwise null. */
export function verifySessionToken(
  token: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): number | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [id, exp, signature] = parts;

  const expected = Buffer.from(sign(`${id}.${exp}`, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;

  const userId = Number(id);
  if (!Number.isInteger(userId) || userId <= 0) return null;
  if (!Number.isInteger(Number(exp)) || Number(exp) < nowSeconds) return null;
  return userId;
}
