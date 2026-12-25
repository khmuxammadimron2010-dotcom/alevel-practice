// Database-backed rate limiting for failed logins / wrong access codes.
// It lives in Postgres (table login_attempts) so it survives restarts and
// works even if you later run more than one server.
import { isIP } from "node:net";
import { query } from "./db";

export const WINDOW_SECONDS = 15 * 60; // counters reset 15 minutes after the first failure

// Limits (per 15 minutes unless noted):
export const LIMITS = {
  loginPerEmail: 8, // protects one account from password guessing
  // Deliberately high: a whole class often shares ONE school IP address, and we
  // only block further failures once reached (legitimate logins still succeed).
  loginPerIp: 150,
  // HARD ceilings (security hardening). The numbers above only slow people down: once they are reached the user sees
  // "Too many failed attempts", but a correct password still gets in from another computer. These two are different:
  // once the ceiling is reached, EVEN THE CORRECT PASSWORD is refused with the same generic "Wrong email or password."
  // until the 15-minute window (WINDOW_SECONDS) ends by itself, so nobody (the Hakimov included) is locked out for
  // ever. They count failures from ALL addresses, so guesses spread over many computers still run into a wall.
  //  - loginHardPerEmail: 100 wrong passwords for ONE email in 15 minutes. A real student mistyping never gets near
  //    this (the soft limit of 8 already asks them to wait); it only stops a many-address guessing attack.
  //  - loginHardPerIp: 1000 failures from ONE address in 15 minutes. A whole school shares one address, but even 300
  //    students each mistyping 3 times stays under this. Above it the slow password hash is not run at all.
  loginHardPerEmail: 100,
  loginHardPerIp: 1000,
  registerPerIp: 60, // wrong class access codes per IP
  registerGlobal: 80, // wrong class access codes globally (blocks IP-header spoofing)
  registerSuccessPerIp: 40, // successful account creations per IP
  savePerMinute: 180, // autosaves per student per 60 s
  finishPerMinute: 30, // finish clicks per student per 60 s
  statusPerMinute: 120, // results status polls per student per 60 s
  startsPerWindow: 10, // test starts per student per 15 min
  teacherRegisterPerIp: 5, // teacher sign-up requests per IP per DAY (they need the Hakimov's approval; no access code)
  teacherRegisterGlobal: 40, // teacher sign-up requests for the whole site per DAY (keeps the approval list readable)
  googleStartPerIp: 30, // "Continue with Google" clicks per IP per 15 min
  googleCallbackPerIp: 60, // Google sign-ins finished per IP per 15 min
  avatarUploadsPerHour: 10, // personal picture uploads per user per hour (key `avatar:upload:user:<id>`)
  bookDownloadsPerHour: 60, // PDF reads/downloads per user per hour (key `book:file:user:<id>`)
  verifyEmailsPerHour: 3, // verification emails per teacher per hour (key `verify:send:user:<id>`)
  verifyLinksPerIp: 30, // verification link tries per IP per 15 min
  aiSuggestionsPerHour: 120, // "Ask AI for a suggestion" clicks per staff user per hour (key `suggest:user:<id>`)
  photoReadsPerHour: 1500, // photo questions the AI types out per Hakimov per hour (key `photo:read:user:<id>`)
  bookUploadsPerHour: 10, // PDF uploads per staff user per hour (key `book:upload:user:<id>`)
};

export type Counter = { fail_count: number; seconds_left: number };

/** The stored counters for several keys, in ONE query (a key with no row is simply missing from the map). */
export async function readCounters(keys: string[], windowSeconds = WINDOW_SECONDS): Promise<Map<string, Counter>> {
  const rows = await query<Counter & { key: string }>(
    `SELECT key, fail_count,
            EXTRACT(EPOCH FROM (window_start + make_interval(secs => $2) - now()))::int AS seconds_left
       FROM login_attempts WHERE key = ANY($1::text[])`,
    [keys, windowSeconds],
  );
  return new Map(rows.map((r) => [r.key, r]));
}

/** How many seconds this counter still blocks at the limit `maxFails` (0 = not blocked). Pure. */
export function waitFor(counter: Counter | undefined, maxFails: number): number {
  if (!counter || counter.seconds_left <= 0 || counter.fail_count < maxFails) return 0;
  return counter.seconds_left;
}

/** How many seconds until this key may try again (0 = not blocked). */
export async function secondsBlocked(key: string, maxFails: number, windowSeconds = WINDOW_SECONDS): Promise<number> {
  return waitFor((await readCounters([key], windowSeconds)).get(key), maxFails);
}

/** Count one event/failure. Starts a fresh window if the old one has expired. Returns the new count. */
export async function recordFailure(key: string, windowSeconds = WINDOW_SECONDS): Promise<number> {
  const rows = await query<{ fail_count: number }>(
    `INSERT INTO login_attempts (key, fail_count, window_start) VALUES ($1, 1, now())
     ON CONFLICT (key) DO UPDATE SET
       fail_count   = CASE WHEN login_attempts.window_start < now() - make_interval(secs => $2)
                           THEN 1 ELSE login_attempts.fail_count + 1 END,
       window_start = CASE WHEN login_attempts.window_start < now() - make_interval(secs => $2)
                           THEN now() ELSE login_attempts.window_start END
     RETURNING fail_count`,
    [key, windowSeconds],
  );
  return rows[0]?.fail_count ?? 1;
}

/** Atomically record one request and report whether it stayed within `maxCount` for `windowSeconds`. */
export async function consumeRateLimit(key: string, maxCount: number, windowSeconds: number): Promise<boolean> {
  const count = await recordFailure(key, windowSeconds);
  return count <= maxCount;
}

/** Forget failures (called after a successful login). */
export async function clearFailures(key: string): Promise<void> {
  await query("DELETE FROM login_attempts WHERE key = $1", [key]);
}

/** Forget failures matching a prefix (e.g. per-IP counters for an email on reset). */
export async function clearFailuresLike(pattern: string): Promise<void> {
  await query("DELETE FROM login_attempts WHERE key LIKE $1", [pattern]);
}

/** Housekeeping: drop counters from old windows. Run at startup. */
export async function cleanupOldAttempts(): Promise<void> {
  await query("DELETE FROM login_attempts WHERE window_start < now() - interval '1 day'");
}

/**
 * Which "client" a rate-limit counter belongs to. IPv4 addresses (and IPv4-mapped IPv6 like ::ffff:1.2.3.4) are kept
 * exactly as they are. An IPv6 address is cut down to its /64 prefix (the first 4 groups): one network owner gets
 * billions of addresses inside one /64, so a counter per full address would give an attacker a fresh counter for
 * every guess. Anything that is not an IP address is returned unchanged.
 */
export function normalizeClientIp(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const groups = ipv6Groups(ip);
  if (!groups) return ip;
  const isV4Mapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  if (isV4Mapped) return ip;
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}

/** The 8 sixteen-bit groups of a valid IPv6 address (handles "::", a trailing IPv4 part and a %zone). */
function ipv6Groups(ip: string): number[] | null {
  let text = ip.split("%")[0].toLowerCase();
  const v4 = text.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    text = text.slice(0, v4.index) + ((a << 8) | b).toString(16) + ":" + ((c << 8) | d).toString(16);
  }
  const [head, tail, ...extra] = text.split("::");
  if (extra.length > 0) return null;
  const toNumbers = (part: string | undefined) => (part ? part.split(":").map((g) => parseInt(g, 16)) : []);
  const first = toNumbers(head);
  const last = toNumbers(tail);
  const missing = 8 - first.length - last.length;
  if (tail === undefined ? missing !== 0 : missing < 0) return null;
  const all = [...first, ...Array(tail === undefined ? 0 : missing).fill(0), ...last];
  return all.length === 8 && all.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? all : null;
}

// Hard cap on password checks (the slow scrypt hash) running at the same time in this server. Without it a flood of
// login requests could queue up thousands of hashes in Node's thread pool and starve everything else. 50 is far above
// a real class logging in together (each check takes well under a second, so 300 students in a minute never reach it).
export const MAX_CONCURRENT_PASSWORD_CHECKS = 50;
let passwordChecksRunning = 0;

/** Run one slow password check if there is room. Returns { busy: true } (and runs nothing) when the server is full. */
export async function withPasswordCheckSlot<T>(work: () => Promise<T>): Promise<{ busy: true } | { busy: false; value: T }> {
  if (passwordChecksRunning >= MAX_CONCURRENT_PASSWORD_CHECKS) return { busy: true };
  passwordChecksRunning++;
  try {
    return { busy: false, value: await work() };
  } finally {
    passwordChecksRunning--;
  }
}

/** The message shown when the server is full (it says nothing about any account). */
export const BUSY_MESSAGE = "The site is busy right now. Please try again in a few seconds.";
