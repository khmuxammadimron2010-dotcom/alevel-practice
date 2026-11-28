// Password hashing with scrypt (built into Node, no extra package).
// Stored format:  scrypt$N$r$p$salt$hash   (salt and hash in base64)
import crypto from "node:crypto";

// The async version runs in Node's thread pool, so 300 students logging in
// at the same time don't freeze the server.
function scrypt(password: string, salt: Buffer, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

const N = 16384; // CPU/memory cost
const R = 8;
const P = 1;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

// A throw-away hash used when the email doesn't exist, so a login attempt for an
// unknown email takes about as long as one for a real email (no user-guessing by timing).
let dummyHash: Promise<string> | undefined;

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const hashToCheck = stored ?? (await (dummyHash ??= hashPassword("not-a-real-password")));
  const parts = hashToCheck.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, "base64");
  const actual = await scrypt(password, Buffer.from(saltB64, "base64"), Number(n), Number(r), Number(p));
  const match = actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  return stored !== null && match;
}

const COMMON_WEAK_PASSWORDS = new Set([
  "12345678",
  "123456789",
  "1234567890",
  "87654321",
  "password",
  "password1",
  "password123",
  "qwertyui",
  "qwerty123",
  "qwertyuiop",
  "iloveyou",
  "admin123",
  "letmein1",
  "welcome1",
  "abc12345",
  "football",
  "baseball",
  "sunshine",
  "princess",
  "trustno1",
]);

/** Returns an error message if a new password is too weak or guessable, or null if acceptable. */
export function checkPasswordStrength(
  password: string,
  context: { name?: string; email?: string; minLength?: number } = {},
): string | null {
  const min = context.minLength ?? 8;
  if (password.length < min) return `Your password must be at least ${min} characters.`;
  const lower = password.trim().toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(lower)) return "That password is too common. Please choose a stronger one.";
  if (/^(.)\1+$/.test(lower)) return "Please choose a password with more than one repeated character.";
  if (context.email) {
    const emailLower = context.email.trim().toLowerCase();
    const local = emailLower.split("@")[0] ?? "";
    if (lower === emailLower || (local.length >= 3 && lower.includes(local))) {
      return "Your password must not contain your email address.";
    }
  }
  if (context.name) {
    const nameLower = context.name.trim().toLowerCase();
    if (nameLower.length >= 3 && lower.includes(nameLower)) {
      return "Your password must not contain your name.";
    }
  }
  return null;
}
