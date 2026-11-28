// Security fixes "job B": password-guessing limits.
//   - IPv6 clients are grouped by their /64 network (one counter for the whole /64).
//   - HARD ceilings on top of the soft limits: per email (100 / 15 min) and per address (1000 / 15 min). Past a ceiling even the
//     correct password is refused with the generic answer, and the slow scrypt hash is not run (per-address ceiling).
//   - A cap on slow password checks running at the same time.
// Real login / change-password actions and real lib/rate-limit.ts on the in-memory Postgres (tests/helpers/pglite.ts); nothing
// touches a real database.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const scrypts = vi.hoisted(() => ({ calls: 0, gate: null as Promise<void> | null }));

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// Count the slow password checks (the real function still runs); a test can hold them at a gate.
vi.mock("@/lib/password", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/password")>();
  return {
    ...original,
    verifyPassword: async (...args: Parameters<typeof original.verifyPassword>) => {
      scrypts.calls++;
      if (scrypts.gate) await scrypts.gate;
      return original.verifyPassword(...args);
    },
  };
});

import { loginAs, outcome, request, resetRequest, seedWorld, type World } from "./security/env";
import { loginAction } from "@/app/actions/auth";
import { changePasswordAction } from "@/app/actions/password";
import { getClientIp } from "@/lib/auth";
import { LIMITS, MAX_CONCURRENT_PASSWORD_CHECKS, normalizeClientIp } from "@/lib/rate-limit";
import { hashPassword } from "@/lib/password";

let w: World;
const GOOD = "alice-password-1";
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const asIp = (ip: string) => {
  resetRequest();
  request.headers = { "x-forwarded-for": ip };
};
const login = async (email: string, password: string, ip: string) => {
  asIp(ip);
  return outcome(() => loginAction({}, form({ email, password })));
};
const loggedIn = (r: Awaited<ReturnType<typeof login>>) => r.kind === "redirect";
const errorOf = (r: Awaited<ReturnType<typeof login>>) => (r.kind === "ok" ? (r.value as { error?: string }).error : undefined);
const seedCounter = (key: string, count: number) =>
  w.rows("INSERT INTO login_attempts (key, fail_count, window_start) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET fail_count = $2, window_start = now()", [key, count]);

beforeAll(async () => {
  w = await seedWorld();
  await w.rows("UPDATE users SET password_hash = $2 WHERE id = $1", [w.alice, await hashPassword(GOOD)]);
  await w.rows("UPDATE users SET password_hash = $2 WHERE id = $1", [w.adminId, await hashPassword("teacher-password-1")]);
}, 60_000);
beforeEach(async () => {
  resetRequest();
  scrypts.calls = 0;
  scrypts.gate = null;
  await w.rows("DELETE FROM login_attempts");
});

describe("IPv6 clients are one client per /64", () => {
  it("normalizeClientIp: IPv6 -> /64 prefix, IPv4 and IPv4-mapped IPv6 unchanged, junk unchanged", () => {
    expect(normalizeClientIp("2001:db8:abcd:1::1")).toBe("2001:db8:abcd:1::/64");
    expect(normalizeClientIp("2001:db8:abcd:1::2")).toBe("2001:db8:abcd:1::/64");
    expect(normalizeClientIp("2001:0DB8:ABCD:0001:ffff:ffff:ffff:ffff")).toBe("2001:db8:abcd:1::/64"); // written in full, upper case
    expect(normalizeClientIp("2001:db8:abcd:2::1")).toBe("2001:db8:abcd:2::/64"); // another /64 stays separate
    expect(normalizeClientIp("2001:db8::1")).toBe("2001:db8:0:0::/64"); // "::" inside the prefix
    expect(normalizeClientIp("::1")).toBe("0:0:0:0::/64");
    expect(normalizeClientIp("fe80::1%eth0")).toBe("fe80:0:0:0::/64"); // zone id dropped
    expect(normalizeClientIp("64:ff9b::192.0.2.33")).toBe("64:ff9b:0:0::/64"); // trailing IPv4 part
    expect(normalizeClientIp("203.0.113.9")).toBe("203.0.113.9");
    expect(normalizeClientIp("::ffff:203.0.113.9")).toBe("::ffff:203.0.113.9");
    expect(normalizeClientIp("::ffff:cb00:7109")).toBe("::ffff:cb00:7109");
    expect(normalizeClientIp("unknown")).toBe("unknown");
  });

  it("getClientIp applies it (x-forwarded-for and x-real-ip)", async () => {
    asIp("2001:db8:abcd:1::dead:beef");
    expect(await getClientIp()).toBe("2001:db8:abcd:1::/64");
    resetRequest();
    request.headers = { "x-real-ip": "2001:db8:abcd:1::5" };
    expect(await getClientIp()).toBe("2001:db8:abcd:1::/64");
    asIp("198.51.100.4");
    expect(await getClientIp()).toBe("198.51.100.4");
  });

  it("8 wrong guesses from ::1 also stop the right password from ::2 in the same /64, but another /64 is not affected", async () => {
    for (let i = 0; i < LIMITS.loginPerEmail; i++) await login("alice@redteam.test", `guess-${i}`, "2001:db8:abcd:1::1");
    expect(loggedIn(await login("alice@redteam.test", GOOD, "2001:db8:abcd:1::2"))).toBe(false);
    expect(loggedIn(await login("alice@redteam.test", GOOD, "2001:db8:abcd:2::1"))).toBe(true);
  }, 60_000);
});

describe("hard per-email ceiling", () => {
  it("100 wrong guesses from 100 different addresses: then even the right password gets the generic answer; it recovers after the window", async () => {
    for (let i = 0; i < LIMITS.loginHardPerEmail; i++) await login("alice@redteam.test", `guess-${i}`, `192.0.2.${i + 1}`);
    const refused = await login("alice@redteam.test", GOOD, "203.0.113.200");
    expect(loggedIn(refused)).toBe(false);
    expect(errorOf(refused)).toBe("Wrong email or password."); // the SAME answer a wrong password gets
    await w.rows("UPDATE login_attempts SET window_start = now() - interval '16 minutes'");
    expect(loggedIn(await login("alice@redteam.test", GOOD, "203.0.113.200"))).toBe(true); // lifts by itself
  }, 120_000);

  it("the Main Admin is covered by the same rule and also recovers by itself", async () => {
    const admin = process.env.ADMIN_EMAIL as string;
    await seedCounter(`login:email:${admin}`, LIMITS.loginHardPerEmail);
    expect(loggedIn(await login(admin, "teacher-password-1", "203.0.113.50"))).toBe(false);
    await w.rows("UPDATE login_attempts SET window_start = now() - interval '16 minutes'");
    expect(loggedIn(await login(admin, "teacher-password-1", "203.0.113.50"))).toBe(true);
  });

  it("just below the ceiling the right password still works from another address, and clears the counters", async () => {
    await seedCounter("login:email:alice@redteam.test", LIMITS.loginHardPerEmail - 1);
    expect(loggedIn(await login("alice@redteam.test", GOOD, "203.0.113.201"))).toBe(true);
    expect(await w.rows("SELECT 1 FROM login_attempts WHERE key = 'login:email:alice@redteam.test'")).toHaveLength(0);
  });

  it("a real student mistyping a few times is never near the ceiling", async () => {
    for (let i = 0; i < 3; i++) expect(errorOf(await login("alice@redteam.test", `typo-${i}`, "203.0.113.202"))).toBe("Wrong email or password.");
    expect(loggedIn(await login("alice@redteam.test", GOOD, "203.0.113.202"))).toBe(true);
  });

  it("the change-password page obeys the same ceiling (generic 'not correct' answer, no hash) and recovers", async () => {
    await seedCounter("login:email:alice@redteam.test", LIMITS.loginHardPerEmail);
    asIp("203.0.113.203");
    loginAs(w.alice);
    const r = await outcome(() => changePasswordAction({}, form({ current: GOOD, next: "a-new-password-2", confirm: "a-new-password-2" })));
    expect(r.kind === "ok" && (r.value as { error?: string }).error).toBe("Your current password is not correct.");
    expect(scrypts.calls).toBe(0);
    expect((await w.rows("SELECT session_version FROM users WHERE id = $1", [w.alice]))[0].session_version).toBe(0); // password untouched
    await w.rows("UPDATE login_attempts SET window_start = now() - interval '16 minutes'");
    asIp("203.0.113.203");
    loginAs(w.alice);
    const ok = await outcome(() => changePasswordAction({}, form({ current: GOOD, next: "a-new-password-2", confirm: "a-new-password-2" })));
    expect(ok.kind === "ok" && (ok.value as { success?: boolean }).success).toBe(true);
    await w.rows("UPDATE users SET password_hash = $2, session_version = 0 WHERE id = $1", [w.alice, await hashPassword(GOOD)]); // put Alice back for later tests
  });
});

describe("hard per-address ceiling skips the slow hash", () => {
  it("at 1000 failures from one address, new made-up emails (and the right password) get the generic answer and scrypt never runs", async () => {
    const ip = "203.0.113.77";
    await seedCounter(`login:ip:${ip}`, LIMITS.loginHardPerIp);
    for (let i = 0; i < 10; i++) expect(errorOf(await login(`nobody-${i}@redteam.test`, "x", ip))).toBe("Wrong email or password.");
    expect(errorOf(await login("alice@redteam.test", GOOD, ip))).toBe("Wrong email or password.");
    expect(scrypts.calls).toBe(0);
    // Another address is untouched, and the block lifts when the window is over.
    expect(loggedIn(await login("alice@redteam.test", GOOD, "203.0.113.78"))).toBe(true);
    await w.rows("UPDATE login_attempts SET window_start = now() - interval '16 minutes'");
    expect(loggedIn(await login("alice@redteam.test", GOOD, ip))).toBe(true);
  });

  it("just below the ceiling the hash still runs (a whole class on one school address keeps working)", async () => {
    const ip = "203.0.113.79";
    await seedCounter(`login:ip:${ip}`, LIMITS.loginHardPerIp - 1);
    expect(loggedIn(await login("alice@redteam.test", GOOD, ip))).toBe(true);
    expect(scrypts.calls).toBe(1);
  });

  it("failures keep being counted while the soft limit is reached, so a flood can really reach the ceiling", async () => {
    const ip = "203.0.113.80";
    await seedCounter(`login:ip:${ip}`, LIMITS.loginPerIp); // soft limit reached
    await login("nobody-a@redteam.test", "x", ip);
    await login("nobody-b@redteam.test", "x", ip);
    expect((await w.rows("SELECT fail_count FROM login_attempts WHERE key = $1", [`login:ip:${ip}`]))[0].fail_count).toBe(LIMITS.loginPerIp + 2);
  });

  it("unknown email and wrong password still give the same answer (no account guessing)", async () => {
    const a = await login("alice@redteam.test", "wrong-password", "203.0.113.81");
    const b = await login("nobody@redteam.test", "wrong-password", "203.0.113.81");
    expect(errorOf(a)).toBe("Wrong email or password.");
    expect(errorOf(b)).toBe(errorOf(a));
    expect(scrypts.calls).toBe(2); // both ran the hash
  });
});

describe("cap on slow password checks at the same time", () => {
  it("over the cap a visitor is told to try again; nothing is counted against them; later logins work", async () => {
    let release = () => {};
    scrypts.gate = new Promise<void>((resolve) => (release = resolve));
    const total = MAX_CONCURRENT_PASSWORD_CHECKS + 5;
    const jobs: Promise<Awaited<ReturnType<typeof login>>>[] = [];
    // Each call needs its own "request" headers, so start them one after the other; they then wait together at the gate.
    for (let i = 0; i < total; i++) {
      asIp(`198.18.${Math.floor(i / 200)}.${(i % 200) + 1}`);
      jobs.push(outcome(() => loginAction({}, form({ email: `nobody-${i}@redteam.test`, password: "x" }))));
      await new Promise((r) => setTimeout(r, 0));
    }
    for (let t = 0; t < 400 && scrypts.calls < MAX_CONCURRENT_PASSWORD_CHECKS; t++) await new Promise((r) => setTimeout(r, 10));
    expect(scrypts.calls).toBe(MAX_CONCURRENT_PASSWORD_CHECKS); // only the cap is running
    release();
    const results = await Promise.all(jobs);
    const busy = results.filter((r) => /busy/i.test(String(errorOf(r))));
    expect(busy).toHaveLength(5);
    expect(results.filter((r) => errorOf(r) === "Wrong email or password.")).toHaveLength(MAX_CONCURRENT_PASSWORD_CHECKS);
    // The slots are free again.
    scrypts.gate = null;
    expect(loggedIn(await login("alice@redteam.test", GOOD, "203.0.113.90"))).toBe(true);
  }, 60_000);
});

describe("normal logins are unaffected", () => {
  it("right password logs in, a wrong one is the generic error, the soft limit still reports a wait", async () => {
    expect(loggedIn(await login("alice@redteam.test", GOOD, "203.0.113.100"))).toBe(true);
    expect(errorOf(await login("alice@redteam.test", "nope", "203.0.113.100"))).toBe("Wrong email or password.");
    for (let i = 0; i < LIMITS.loginPerEmail; i++) await login("alice@redteam.test", `guess-${i}`, "203.0.113.101");
    expect(errorOf(await login("alice@redteam.test", GOOD, "203.0.113.101"))).toMatch(/Too many failed attempts/);
    // A classmate on another computer can still not be locked out by those guesses.
    expect(loggedIn(await login("alice@redteam.test", GOOD, "203.0.113.102"))).toBe(true);
  }, 60_000);
});
