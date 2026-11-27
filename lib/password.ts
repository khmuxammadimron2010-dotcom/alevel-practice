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
