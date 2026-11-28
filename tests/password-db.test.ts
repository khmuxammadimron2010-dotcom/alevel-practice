// Password reset, forced change, change-my-password, rate limiting and "log out everywhere".
// Runs the REAL login / reset / change code and the REAL lib/auth against an in-memory Postgres
// (tests/helpers/pglite.ts). Only the cookie jar and redirects are faked. The real database is never touched.
import { beforeAll, describe, expect, it, vi } from "vitest";

// A pretend browser cookie jar (one device at a time; tests swap sessions to act as another device).
const jar = vi.hoisted(() => {
  process.env.SESSION_SECRET = "s".repeat(48); // a throw-away secret, only for these tests
  return { cookies: new Map<string, string>(), ip: "10.0.0.1" };
});

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.cookies.set(name, value),
    delete: (name: string) => void jar.cookies.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": jar.ip }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
// React's cache() remembers a result for one page request; in a test there are no requests, so skip it.
vi.mock("react", async (importOriginal) => ({ ...(await importOriginal<typeof import("react")>()), cache: <T,>(fn: T) => fn }));

import { memoryDb } from "./helpers/pglite";
import { loginAction } from "@/app/actions/auth";
import { changePasswordAction } from "@/app/actions/password";
import { resetPasswordAction } from "@/app/actions/students";
import { getActiveUser, getCurrentUser, requireAdmin, requireStudent } from "@/lib/auth";
import { generateTemporaryPassword } from "@/lib/admin/password-reset";
import { hashPassword } from "@/lib/password";

let db: Awaited<ReturnType<typeof memoryDb>>;
let classId: number;
let counter = 0;
const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;

const ADMIN_EMAIL = "teacher@example.com";
const ADMIN_PASSWORD = "teacher-pass-1";

async function newStudent(password = "student-pass-1"): Promise<{ id: number; email: string; password: string }> {
  counter++;
  const email = `student${counter}@example.com`;
  const r = await rows(
    "INSERT INTO users (email, name, password_hash, role, class_id) VALUES ($1, $2, $3, 'student', $4) RETURNING id",
    [email, `Student ${counter}`, await hashPassword(password), classId],
  );
  return { id: r[0].id as number, email, password };
}

/** Log in through the real login action. Returns where it sent us, or the error shown on the form. */
async function login(email: string, password: string): Promise<{ redirect?: string; error?: string }> {
  const form = new FormData();
  form.set("email", email);
  form.set("password", password);
  try {
    return { error: (await loginAction({}, form)).error };
  } catch (err) {
    const message = (err as Error).message;
    if (message.startsWith("REDIRECT:")) return { redirect: message.slice("REDIRECT:".length) };
    throw err;
  }
}

/** Run an action that ends in a redirect (or returns a state). */
async function run<T>(fn: () => Promise<T>): Promise<{ redirect?: string; state?: T }> {
  try {
    return { state: await fn() };
  } catch (err) {
    const message = (err as Error).message;
    if (message.startsWith("REDIRECT:")) return { redirect: message.slice("REDIRECT:".length) };
    throw err;
  }
}

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const changePassword = (current: string, next: string, confirm = next) =>
  run(() => changePasswordAction({}, form({ current, next, confirm })));
const resetPassword = (studentId: number | string) => run(() => resetPasswordAction({}, form({ student_id: String(studentId) })));

const logOut = () => void jar.cookies.delete("session");
const sessionToken = () => jar.cookies.get("session");
const useSession = (token: string | undefined) => (token ? void jar.cookies.set("session", token) : logOut());
const userRow = async (id: number) => (await rows("SELECT password_hash, must_change_password, session_version FROM users WHERE id = $1", [id]))[0];

beforeAll(async () => {
  db = await memoryDb();
  classId = (await rows("INSERT INTO classes (name) VALUES ('Year 12A') RETURNING id"))[0].id as number;
  await db.run("INSERT INTO users (email, name, password_hash, role) VALUES ($1, 'Teacher', $2, 'admin')", [ADMIN_EMAIL, await hashPassword(ADMIN_PASSWORD)]);
});

describe("the temporary password", () => {
  it("is 12+ characters, easy to read, and never contains look-alike characters", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const password = generateTemporaryPassword();
      expect(password).toMatch(/^[a-hj-km-np-z2-9]{4}-[a-hj-km-np-z2-9]{4}-[a-hj-km-np-z2-9]{4}$/);
      expect(password.length).toBeGreaterThanOrEqual(12);
      expect(password).not.toMatch(/[0Oo1lIi]/); // 0/O, 1/l/I, and i
      seen.add(password);
    }
    expect(seen.size).toBe(300); // random: no repeats
  });
});

describe("only the teacher can reset a password", () => {
  it("a student cannot reset anybody (not even another student), and a visitor cannot either", async () => {
    const victim = await newStudent();
    const attacker = await newStudent();
    const before = await userRow(victim.id);

    expect((await login(attacker.email, attacker.password)).redirect).toBe("/dashboard");
    expect((await resetPassword(victim.id)).redirect).toBe("/dashboard"); // requireAdmin sends a student away
    expect(await userRow(victim.id)).toEqual(before); // nothing changed

    logOut();
    expect((await resetPassword(victim.id)).redirect).toBe("/login");
    expect(await userRow(victim.id)).toEqual(before);
  });

  it("the teacher's reset gives a temporary password, stored only as a hash and never logged", async () => {
    const student = await newStudent();
    const before = await userRow(student.id);
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));

    logOut();
    await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    const result = (await resetPassword(student.id)).state;
    expect(result?.reset).toMatchObject({ name: expect.any(String), email: student.email, tempPassword: expect.stringMatching(/^[a-z2-9-]{14}$/) });
    const temp = result!.reset!.tempPassword;

    const after = await userRow(student.id);
    expect(after.password_hash).toMatch(/^scrypt\$/);
    expect(after.password_hash).not.toBe(before.password_hash);
    expect(after.must_change_password).toBe(true);
    expect(after.session_version).toBe((before.session_version as number) + 1);
    // The plain text is nowhere in the user's row...
    expect(JSON.stringify(await rows("SELECT * FROM users WHERE id = $1", [student.id]))).not.toContain(temp);
    // ...and nothing was written to the logs.
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(temp);
    spies.forEach((spy) => spy.mockRestore());
  });

  it("cannot reset the teacher's own account (or a student that does not exist)", async () => {
    logOut();
    await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    const adminId = (await rows("SELECT id FROM users WHERE email = $1", [ADMIN_EMAIL]))[0].id as number;
    const before = await userRow(adminId);
    expect((await resetPassword(adminId)).state).toEqual({ error: "That student was not found." });
    expect((await resetPassword(999999)).state).toEqual({ error: "That student was not found." });
    expect((await resetPassword("abc")).state).toEqual({ error: "Unknown student." });
    expect(await userRow(adminId)).toEqual(before);
    expect((await login(ADMIN_EMAIL, ADMIN_PASSWORD)).redirect).toBe("/admin"); // the teacher still logs in
  });
});

describe("after a reset: the temporary password works once and forces a change", () => {
  it("logs in with the temporary password, then is held on the Choose a new password page until it is done", async () => {
    const student = await newStudent();
    logOut();
    await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    const temp = (await resetPassword(student.id)).state!.reset!.tempPassword;

    logOut();
    expect((await login(student.email, student.password)).error).toBe("Wrong email or password."); // the old password is gone
    expect((await login(student.email, temp)).redirect).toBe("/change-password");

    // Every protected page (they all start with requireStudent / requireAdmin) sends the student back.
    expect((await getCurrentUser())?.mustChangePassword).toBe(true);
    expect((await run(() => requireStudent())).redirect).toBe("/change-password");
    expect((await run(() => requireAdmin())).redirect).toBe("/change-password");
    // The data endpoints (autosave, status, pictures) treat them as not allowed yet.
    expect(await getActiveUser()).toBeNull();

    // They choose a new password (asking for the temporary one as the "current" password) and carry on.
    expect((await changePassword(temp, "my-own-new-pass")).redirect).toBe("/dashboard");
    expect((await userRow(student.id)).must_change_password).toBe(false);
    expect((await requireStudent()).id).toBe(student.id);
    expect((await getActiveUser())?.id).toBe(student.id);

    // The temporary password worked ONCE: it is dead now. The new one works.
    logOut();
    expect((await login(student.email, temp)).error).toBe("Wrong email or password.");
    expect((await login(student.email, "my-own-new-pass")).redirect).toBe("/dashboard");
  });

  it("a reset also lifts a lock-out caused by too many wrong passwords", async () => {
    const student = await newStudent();
    logOut();
    for (let i = 0; i < 8; i++) await login(student.email, "wrong-guess");
    expect((await login(student.email, student.password)).error).toContain("Too many failed attempts");

    await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    const temp = (await resetPassword(student.id)).state!.reset!.tempPassword;
    logOut();
    expect((await login(student.email, temp)).redirect).toBe("/change-password");
  });
});

describe("changing your own password", () => {
  it("needs a login, a correct current password and a valid new one", async () => {
    logOut();
    expect((await changePassword("a", "b")).redirect).toBe("/login");

    const student = await newStudent();
    await login(student.email, student.password);
    const before = await userRow(student.id);

    const refused = async (current: string, next: string, confirm: string | undefined, message: string) => {
      const result = await changePassword(current, next, confirm);
      expect(result.state?.error).toContain(message);
      expect(await userRow(student.id)).toEqual(before); // nothing was saved
    };
    await refused("", "new-password-1", "new-password-1", "current password");
    await refused(student.password, "short", "short", "at least 8");
    await refused(student.password, "new-password-1", "new-password-2", "not the same");
    await refused(student.password, student.password, student.password, "different");
    await refused("not-my-password", "new-password-1", "new-password-1", "current password is not correct");
  });

  it("works for a student: this device stays logged in and the new password is used from then on", async () => {
    const student = await newStudent();
    logOut();
    await login(student.email, student.password);
    const result = await changePassword(student.password, "brand-new-pass");
    expect(result.state).toMatchObject({ success: true });
    expect((await getCurrentUser())?.id).toBe(student.id); // still logged in here, thanks to the fresh cookie
    expect((await userRow(student.id)).session_version).toBe(1);

    logOut();
    expect((await login(student.email, student.password)).error).toBe("Wrong email or password.");
    expect((await login(student.email, "brand-new-pass")).redirect).toBe("/dashboard");
  });

  it("works for the teacher too (same page, same rules)", async () => {
    logOut();
    await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    expect((await changePassword(ADMIN_PASSWORD, "quartz-river-2")).state).toMatchObject({ success: true });
    expect((await requireAdmin()).email).toBe(ADMIN_EMAIL);

    logOut();
    expect((await login(ADMIN_EMAIL, ADMIN_PASSWORD)).error).toBe("Wrong email or password.");
    expect((await login(ADMIN_EMAIL, "quartz-river-2")).redirect).toBe("/admin");
  });
});

describe("wrong current passwords are rate limited (shared with the login limit)", () => {
  it("refuses wrong current passwords, then blocks even the right one, here AND on the login form", async () => {
    const student = await newStudent();
    logOut();
    await login(student.email, student.password);

    for (let i = 0; i < 8; i++) {
      expect((await changePassword("wrong-current", "new-password-1")).state?.error).toContain("current password is not correct");
    }
    // The limit is reached: now even the CORRECT current password is refused for a while.
    const blocked = await changePassword(student.password, "new-password-1");
    expect(blocked.state?.error).toContain("Too many wrong passwords");
    // The same counter blocks the login form (you cannot dodge the login limit through this page).
    logOut();
    expect((await login(student.email, student.password)).error).toContain("Too many failed attempts");
    expect((await userRow(student.id)).session_version).toBe(0); // the password was never changed
  });

  it("a correct change wipes the earlier mistakes", async () => {
    const student = await newStudent();
    logOut();
    await login(student.email, student.password);
    await changePassword("wrong-current", "new-password-1");
    await changePassword("wrong-current", "new-password-1");
    expect(await rows("SELECT 1 FROM login_attempts WHERE key = $1", [`login:email:${student.email}`])).toHaveLength(1);
    await changePassword(student.password, "new-password-1");
    expect(await rows("SELECT 1 FROM login_attempts WHERE key = $1", [`login:email:${student.email}`])).toHaveLength(0);
  });
});

describe("old logins stop working after a change or a reset (log out everywhere)", () => {
  it("changing the password on one device logs out the other devices", async () => {
    const student = await newStudent();

    logOut();
    await login(student.email, student.password);
    const laptop = sessionToken(); // device A
    logOut();
    await login(student.email, student.password);
    const phone = sessionToken(); // device B (same user, same version)
    expect(laptop).toBeTruthy();
    useSession(laptop);
    expect((await getCurrentUser())?.id).toBe(student.id); // both work before the change

    useSession(phone);
    expect((await changePassword(student.password, "changed-on-phone")).state).toMatchObject({ success: true });
    const phoneAfter = sessionToken();
    expect(phoneAfter).not.toBe(phone); // a fresh cookie for the device that changed it

    useSession(laptop);
    expect(await getCurrentUser()).toBeNull(); // the other device is logged out
    expect((await run(() => requireStudent())).redirect).toBe("/login");
    useSession(phone);
    expect(await getCurrentUser()).toBeNull(); // even this device's OLD cookie is dead
    useSession(phoneAfter);
    expect((await getCurrentUser())?.id).toBe(student.id); // the new cookie works
  });

  it("a teacher reset logs the student out everywhere", async () => {
    const student = await newStudent();
    logOut();
    await login(student.email, student.password);
    const studentSession = sessionToken();
    expect((await getCurrentUser())?.id).toBe(student.id);

    logOut();
    await login(ADMIN_EMAIL, "quartz-river-2");
    await resetPassword(student.id);

    useSession(studentSession);
    expect(await getCurrentUser()).toBeNull();
  });

  it("a cookie with the wrong session version is refused even though it is correctly signed", async () => {
    const student = await newStudent();
    logOut();
    await login(student.email, student.password);
    const token = sessionToken()!;
    const [id, , exp, signature] = token.split(".");
    // Forging a different version breaks the signature; the real old version no longer matches the database.
    useSession(`${id}.5.${exp}.${signature}`);
    expect(await getCurrentUser()).toBeNull();
    await db.run("UPDATE users SET session_version = session_version + 1 WHERE id = $1", [student.id]);
    useSession(token);
    expect(await getCurrentUser()).toBeNull();
  });
});
