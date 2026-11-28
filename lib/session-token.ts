// Signed session tokens (no database table needed).
// Token format:  <userId>.<sessionVersion>.<expiresAtSeconds>.<signature>
// The signature is an HMAC of the first three parts using SESSION_SECRET, so the
// browser cannot change the user id, the version or the expiry without us noticing.
//
// The session version is what makes "log out everywhere" possible: when a user's password is
// changed or reset, users.session_version goes up by one, and every token made with the old
// number is rejected by lib/auth.ts (see getCurrentUser).
import crypto from "node:crypto";

// Shorter lifetime (8 hours = one school day) limits exposure on shared school computers.
export const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

// "v2" in the signed text: tokens from before session versions existed (3 parts, "v1") no longer
// verify, so everybody simply logs in once more after this update.
function sign(payload: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(`v2.${payload}`).digest("base64url");
}

export type SessionClaims = { userId: number; version: number };

export function createSessionToken(
  userId: number,
  version: number,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const payload = `${userId}.${version}.${nowSeconds + SESSION_MAX_AGE_SECONDS}`;
  return `${payload}.${sign(payload, secret)}`;
}

/** Returns who the token belongs to and its version if it is genuine and not expired, otherwise null. */
export function verifySessionToken(
  token: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): SessionClaims | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [id, version, exp, signature] = parts;

  const expected = Buffer.from(sign(`${id}.${version}.${exp}`, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;

  const userId = Number(id);
  const versionNumber = Number(version);
  if (!Number.isInteger(userId) || userId <= 0) return null;
  if (!Number.isInteger(versionNumber) || versionNumber < 0) return null;
  if (!Number.isInteger(Number(exp)) || Number(exp) < nowSeconds) return null;
  return { userId, version: versionNumber };
}
