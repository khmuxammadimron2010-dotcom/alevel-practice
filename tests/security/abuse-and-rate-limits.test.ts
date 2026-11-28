// RED TEAM, items 8 (sizes) and 12 (rate limits, account-lockout griefing, shared school IP).
// Real login/register/password actions, real lib/rate-limit.ts (login_attempts table), in-memory database.
// "ATTACK SUCCEEDS" tests are written as the secure behaviour we WANT, so they fail today (see env.ts: vulnerable()).
// Under test: app/actions/auth.ts, app/actions/password.ts, app/actions/attempts.ts, lib/rate-limit.ts, lib/auth.ts (getClientIp), next.config.ts.
import fs from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("../helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./env")).headersModule());
vi.mock("next/navigation", async () => (await import("./env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { loginAs, outcome, request, resetRequest, seedWorld, type World } from "./env";
import { loginAction, registerAction } from "@/app/actions/auth";
import { changePasswordAction } from "@/app/actions/password";
import { finishAttemptAction, saveAnswerAction, startTestAction } from "@/app/actions/attempts";
import { uploadQuestionsAction } from "@/app/actions/questions";
import { importTopicalPackAction } from "@/app/actions/topical";
import { GET as statusRoute } from "@/app/api/attempts/[id]/status/route";
import { LIMITS } from "@/lib/rate-limit";
import { hashPassword } from "@/lib/password";

let w: World;
const CODE = "red-team-class-code";
const ROOT = path.resolve(__dirname, "../..");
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
const loginOk = (r: Awaited<ReturnType<typeof login>>) => r.kind === "redirect";
const errorOf = (r: Awaited<ReturnType<typeof login>>) => (r.kind === "ok" ? (r.value as { error?: string }).error : undefined);
const reset = () => w.rows("DELETE FROM login_attempts");

beforeAll(async () => {
  w = await seedWorld();
  await w.rows("UPDATE users SET password_hash = $2 WHERE id = $1", [w.alice, await hashPassword("alice-password-1")]);
  await w.rows("UPDATE users SET password_hash = $2 WHERE id = $1", [w.adminId, await hashPassword("teacher-password-1")]);
}, 60_000);
beforeEach(async () => {
  resetRequest();
  await reset();
});

describe("12a. brute-force protection that works today", () => {
  it("after 8 wrong passwords for one email, further guesses are refused: password guessing is capped at 8 per 15 minutes", async () => {
    for (let i = 0; i < 8; i++) expect(errorOf(await login("alice@redteam.test", `guess-${i}`, "10.0.0.1"))).toBe("Wrong email or password.");
    const ninth = await login("alice@redteam.test", "alice-password-1", "10.0.0.1"); // even the RIGHT password is refused while locked
    expect(loginOk(ninth)).toBe(false);
    expect(errorOf(ninth)).toMatch(/Too many failed attempts\. Please try again in \d+ minute/);
  });

  it("the lock is temporary: it lifts when the 15-minute window is over", async () => {
    for (let i = 0; i < 8; i++) await login("alice@redteam.test", `guess-${i}`, "10.0.0.1");
    await w.rows("UPDATE login_attempts SET window_start = now() - interval '16 minutes'");
    expect(loginOk(await login("alice@redteam.test", "alice-password-1", "10.0.0.1"))).toBe(true);
  });

  it("wrong access codes at registration are capped per IP (60 per 15 minutes)", async () => {
    let blockedAt = 0;
    for (let i = 1; i <= LIMITS.registerPerIp + 2; i++) {
      asIp("10.0.0.2");
      const r = await outcome(() => registerAction({}, form({ name: "G", email: `guess${i}@redteam.test`, password: "password-1234", code: `wrong-${i}`, classId: String(w.classA) })));
      if (/Too many failed attempts/.test(String(errorOf(r as never)))) {
        blockedAt = i;
        break;
      }
    }
    expect(blockedAt).toBe(LIMITS.registerPerIp + 1);
  });

  it("guessing the current password on the 'change password' page uses the SAME counters as login (no side door)", async () => {
    for (let i = 0; i < 8; i++) {
      asIp("10.0.0.3");
      loginAs(w.alice);
      await outcome(() => changePasswordAction({}, form({ current: `guess-${i}`, next: "a-new-password-2", confirm: "a-new-password-2" })));
    }
    expect(loginOk(await login("alice@redteam.test", "alice-password-1", "10.0.0.3"))).toBe(false);
  });

  it("a 1,000,000-character password is cut to 200 characters before it reaches the slow hash (no CPU bomb)", async () => {
    const started = Date.now();
    const r = await login("alice@redteam.test", "p".repeat(1_000_000), "10.0.0.4");
    expect(errorOf(r)).toBe("Wrong email or password.");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("wrong passwords for DIFFERENT emails are counted separately: one failed login does not lock a classmate", async () => {
    await login("bob@redteam.test", "wrong", "10.0.0.5");
    expect(loginOk(await login("alice@redteam.test", "alice-password-1", "10.0.0.5"))).toBe(true);
  });
});

describe("12b. account-lockout GRIEFING: a student locking out a classmate or the teacher", () => {
  it("a classmate cannot lock Alice out: 8 wrong passwords typed against Alice's email do not stop Alice logging in with her RIGHT password", async () => {
    for (let i = 0; i < 8; i++) await login("alice@redteam.test", `mallory-${i}`, "10.20.0.66"); // Mallory, on her own computer
    const alice = await login("alice@redteam.test", "alice-password-1", "10.20.0.7"); // Alice, on another computer (different IP)
    expect(loginOk(alice), `Alice was refused: ${errorOf(alice)}`).toBe(true);
  });

  it("a student cannot lock the TEACHER out of the admin account the same way (8 wrong passwords against the teacher's email)", async () => {
    for (let i = 0; i < 8; i++) await login("teacher@redteam.test", `mallory-${i}`, "10.20.0.66");
    const teacher = await login("teacher@redteam.test", "teacher-password-1", "10.20.0.1");
    expect(loginOk(teacher), `The teacher was refused: ${errorOf(teacher)}`).toBe(true);
  });

  it("the lock cannot be repeated forever: Mallory re-locks Alice every 15 minutes with one cheap script (the lock does not escalate against HER)", async () => {
    // A defender wants: the more Mallory fails, the more it costs Mallory, never Alice. Today the cost lands on Alice only.
    let aliceLockedRounds = 0;
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 8; i++) await login("alice@redteam.test", `mallory-${round}-${i}`, "10.20.0.66");
      if (!loginOk(await login("alice@redteam.test", "alice-password-1", "10.20.0.7"))) aliceLockedRounds++;
      await w.rows("UPDATE login_attempts SET window_start = now() - interval '16 minutes'"); // the 15 minutes pass
    }
    expect(aliceLockedRounds).toBe(0);
  });

  it("a whole school behind ONE IP cannot be locked out by one student: 150 wrong logins from the school IP do not stop the right password", async () => {
    // (a class often shares one school IP; the per-IP limit of 150 failures is meant to be high enough, but one student can reach it)
    const SCHOOL = "203.0.113.10";
    for (let batch = 0; batch < 6; batch++) {
      await Promise.all(Array.from({ length: 25 }, (_, i) => login(`nobody${batch}-${i}@redteam.test`, "x", SCHOOL)));
    }
    const alice = await login("alice@redteam.test", "alice-password-1", SCHOOL);
    expect(loginOk(alice), `Alice (and every other student and the teacher) is refused: ${errorOf(alice)}`).toBe(true);
  }, 120_000);

  it("the same school-IP flood cannot stop NEW students registering with the right class code", async () => {
    const SCHOOL = "203.0.113.11";
    for (let i = 0; i < LIMITS.registerPerIp; i++) {
      asIp(SCHOOL);
      await outcome(() => registerAction({}, form({ name: "G", email: `flood${i}@redteam.test`, password: "password-1234", code: "wrong", classId: String(w.classA) })));
    }
    asIp(SCHOOL);
    const honest = await outcome(() => registerAction({}, form({ name: "New Kid", email: "newkid@redteam.test", password: "password-1234", code: CODE, classId: String(w.classA) })));
    expect(honest.kind, "the new student was refused because of somebody else's wrong codes").toBe("redirect");
  });
});

describe("12c. can the per-IP limits be dodged? (the IP comes from the x-forwarded-for header)", () => {
  it("a different made-up x-forwarded-for on every request does NOT let an attacker guess the class access code without limit", async () => {
    let blocked = 0;
    for (let i = 0; i < LIMITS.registerPerIp + 40; i++) {
      asIp(`198.51.100.${i % 250}.${i}`.slice(0, 40)); // every request pretends to come from a new address
      const r = await outcome(() => registerAction({}, form({ name: "G", email: `spoof${i}@redteam.test`, password: "password-1234", code: `guess-${i}`, classId: String(w.classA) })));
      if (/Too many failed attempts/.test(String(errorOf(r as never)))) blocked++;
    }
    expect(blocked, "100 wrong codes in a row, never blocked").toBeGreaterThan(0);
  });

  it("(control) the same 100 wrong codes from ONE address ARE blocked after 60", async () => {
    let blocked = 0;
    for (let i = 0; i < LIMITS.registerPerIp + 40; i++) {
      asIp("198.51.100.250");
      const r = await outcome(() => registerAction({}, form({ name: "G", email: `one${i}@redteam.test`, password: "password-1234", code: `guess-${i}`, classId: String(w.classA) })));
      if (/Too many failed attempts/.test(String(errorOf(r as never)))) blocked++;
    }
    expect(blocked).toBe(40);
  });

  it("the code is compared in constant time (sha256 then timingSafeEqual): its length and prefix cannot be learned from timing", () => {
    const src = fs.readFileSync(path.join(ROOT, "lib/registration.ts"), "utf8"); // the shared access-code check
    expect(src).toMatch(/timingSafeEqual/);
    expect(src).toMatch(/createHash\("sha256"\)/);
  });
});

describe("12d. endpoints with NO rate limit at all", () => {
  let attemptId: number;
  beforeAll(async () => {
    loginAs(w.alice);
    const r = await outcome(() => startTestAction(form({ topic_id: String(w.topicId), level: "AS" })));
    attemptId = Number(/\/test\/(\d+)/.exec((r as { to: string }).to)![1]);
  });
  beforeEach(() => loginAs(w.alice));

  it("autosave is limited per student (400 saves in a tight loop are not all accepted)", async () => {
    let ok = 0;
    for (let i = 1; i <= 400; i++) if ((await saveAnswerAction(attemptId, w.q.long, `draft ${i}`, i)).ok) ok++;
    expect(ok, "all 400 saves hit the database").toBeLessThan(400);
  });

  it("the results-page status poll is limited per student (400 polls in a tight loop are not all answered)", async () => {
    let ok = 0;
    for (let i = 0; i < 400; i++) if ((await statusRoute(new Request("http://x"), { params: Promise.resolve({ id: String(attemptId) }) })).status === 200) ok++;
    expect(ok).toBeLessThan(400);
  });

  it("Finish is limited per student (200 Finish presses on one attempt are not all processed)", async () => {
    let processed = 0;
    for (let i = 0; i < 200; i++) if ((await finishAttemptAction(attemptId)).ok) processed++;
    expect(processed).toBeLessThan(200);
  });

  it("making accounts is limited per IP: 70 successful registrations from one address are not all accepted", async () => {
    let made = 0;
    for (let i = 0; i < 70; i++) {
      asIp("203.0.113.99");
      const r = await outcome(() => registerAction({}, form({ name: `Bot ${i}`, email: `bot${i}@redteam.test`, password: "password-1234", code: CODE, classId: String(w.classA) })));
      if (r.kind === "redirect") made++;
    }
    expect(made, "70 accounts created from one IP in a few seconds").toBeLessThan(70);
  }, 120_000);
});

describe("8b. request, field and upload sizes", () => {
  it("the admin CSV upload (2 MB) and topical pack upload (25 MB) refuse bigger files before parsing them", async () => {
    loginAs(w.adminId);
    const csv = new File(["x".repeat(3 * 1024 * 1024)], "big.csv", { type: "text/csv" });
    const f1 = form({ subject_id: String(w.subjectId) });
    f1.set("file", csv);
    expect(JSON.stringify(await outcome(() => uploadQuestionsAction({}, f1)))).toMatch(/bigger than 2 MB/);
    const pack = new File([new Uint8Array(26 * 1024 * 1024)], "big.html", { type: "text/html" });
    const f2 = form({ subject_id: String(w.subjectId), level: "AS" });
    f2.set("file", pack);
    expect(JSON.stringify(await outcome(() => importTopicalPackAction({}, f2)))).toMatch(/bigger than 25 MB/);
  }, 60_000);

  it("name, email, password and class code are cut to 80 / 200 / 200 / 200 characters before use", () => {
    const src = fs.readFileSync(path.join(ROOT, "app/actions/auth.ts"), "utf8");
    expect(src).toMatch(/text\(formData, "name", 80\)/);
    expect(src).toMatch(/text\(formData, "email", 200\)/);
    expect(src).toMatch(/text\(formData, "password", 200\)/);
    expect(src).toMatch(/text\(formData, "code", 200\)/);
  });

  it("only the actions that need big uploads accept big bodies: today EVERY server action (login, autosave ...) accepts a 30 MB request", () => {
    const cfg = fs.readFileSync(path.join(ROOT, "next.config.ts"), "utf8");
    const limit = /bodySizeLimit:\s*"(\d+)mb"/.exec(cfg);
    expect(limit, "bodySizeLimit not found").toBeTruthy();
    expect(Number(limit![1]), "bodySizeLimit applies to the login form and to autosave too").toBeLessThanOrEqual(2);
  });
});
