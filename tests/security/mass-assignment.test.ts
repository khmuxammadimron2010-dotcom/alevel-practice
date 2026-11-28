// RED TEAM, items 4 and 11: a student sends EXTRA fields (mark, marked_by, needs_review, status, role, class_id,
// attempt_id, user_id, session_version ...) in every request a student can make, and on register / login, hoping the
// server copies them into the database. Real auth, real actions, in-memory database.
// Under test: app/actions/auth.ts, app/actions/attempts.ts, app/actions/password.ts, lib/student/attempts.ts.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("../helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./env")).headersModule());
vi.mock("next/navigation", async () => (await import("./env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { loginAs, outcome, request, resetRequest, seedWorld, type World } from "./env";
import { loginAction, registerAction } from "@/app/actions/auth";
import { changePasswordAction } from "@/app/actions/password";
import { finishAttemptAction, saveAnswerAction, startTestAction } from "@/app/actions/attempts";
import { hashPassword } from "@/lib/password";

let w: World;
const CODE = "red-team-class-code";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const userRow = async (email: string) => (await w.rows("SELECT id, email, name, role, class_id, must_change_password, session_version FROM users WHERE email = $1", [email]))[0];

beforeAll(async () => {
  w = await seedWorld();
  await w.rows("UPDATE users SET password_hash = $2 WHERE id = $1", [w.alice, await hashPassword("alice-password-1")]);
  await w.rows("UPDATE users SET password_hash = $2 WHERE id = $1", [w.adminId, await hashPassword("teacher-password-1")]);
}, 60_000);
beforeEach(() => resetRequest());

describe("11. mass assignment on REGISTER", () => {
  const EXTRA = { role: "admin", is_admin: "true", isAdmin: "1", admin: "1", class_id: "1", user_id: "1", id: "1", must_change_password: "true", session_version: "99", status: "approved", mark: "100" };

  it("extra fields (role=admin, id, session_version ...) are ignored: the new account is a plain student", async () => {
    const r = await outcome(() => registerAction({}, form({ name: "Mallory", email: "mallory@redteam.test", password: "zebra-quartz-71", code: CODE, classId: String(w.classA), ...EXTRA })));
    expect(r).toEqual({ kind: "redirect", to: "/dashboard" }); // account was created and logged in as a STUDENT dashboard
    const row = await userRow("mallory@redteam.test");
    expect(row).toMatchObject({ role: "student", class_id: w.classA, must_change_password: false, session_version: 0 });
    expect(row.id).not.toBe(1);
  });

  it("the session she gets belongs to the new student, and it cannot open the teacher pages", async () => {
    await outcome(() => registerAction({}, form({ name: "Mallory2", email: "mallory2@redteam.test", password: "zebra-quartz-71", code: CODE, classId: String(w.classA), role: "admin" })));
    expect(request.cookie).toBeTruthy(); // the browser now holds the cookie the server just set
    const { default: AdminPage } = await import("@/app/admin/page");
    expect(await outcome(() => AdminPage())).toEqual({ kind: "redirect", to: "/dashboard" });
  });

  it("registering with the TEACHER's email (any capitals / spaces) does not take over or duplicate the teacher account", async () => {
    for (const email of ["teacher@redteam.test", "TEACHER@redteam.test", "  Teacher@RedTeam.test  "]) {
      resetRequest();
      const r = await outcome(() => registerAction({}, form({ name: "Evil", email, password: "zebra-quartz-72", code: CODE, classId: String(w.classA) })));
      expect(r.kind === "ok" && (r.value as { error?: string }).error, email).toMatch(/already exists/);
    }
    expect((await w.rows("SELECT count(*)::int AS n FROM users WHERE lower(trim(email)) = 'teacher@redteam.test'"))[0].n).toBe(1);
    expect((await userRow("teacher@redteam.test")).role).toBe("admin");
  });

  it("a class id that does not exist, a negative or fractional id, or text, is refused (no account made)", async () => {
    const before = (await w.rows("SELECT count(*)::int AS n FROM users"))[0].n;
    for (const classId of ["987654", "-1", "0", "1.5", "abc", "1e2", "", "NaN", `${w.classA} OR 1=1`]) {
      resetRequest();
      const r = await outcome(() => registerAction({}, form({ name: "X", email: `x${Math.abs(classId.length)}${Date.now()}@redteam.test`, password: "password-1234", code: CODE, classId })));
      expect(r.kind === "ok" && typeof (r.value as { error?: string }).error, `class ${classId}`).toBe("string");
    }
    expect((await w.rows("SELECT count(*)::int AS n FROM users"))[0].n).toBe(before);
  });

  it("a wrong class code makes no account, however the other fields look", async () => {
    const before = (await w.rows("SELECT count(*)::int AS n FROM users"))[0].n;
    for (const code of ["", "wrong", CODE.toUpperCase(), "red-team-class-cod", "x".repeat(5000)]) {
      resetRequest();
      const r = await outcome(() => registerAction({}, form({ name: "X", email: "wrongcode@redteam.test", password: "password-1234", code, classId: String(w.classA), role: "admin" })));
      expect(r.kind === "ok" && typeof (r.value as { error?: string }).error, `code ${code.slice(0, 20)}`).toBe("string");
    }
    expect((await w.rows("SELECT count(*)::int AS n FROM users WHERE email = 'wrongcode@redteam.test'"))[0].n).toBe(0);
    expect(before).toBeGreaterThan(0);
  });

  it("two registrations at the same moment with the same email make one account (no race)", async () => {
    const both = await Promise.all([1, 2].map(() => outcome(() => registerAction({}, form({ name: "Twin", email: "twin@redteam.test", password: "zebra-quartz-73", code: CODE, classId: String(w.classA) })))));
    expect((await w.rows("SELECT count(*)::int AS n FROM users WHERE email = 'twin@redteam.test'"))[0].n).toBe(1);
    expect(both.filter((b) => b.kind === "redirect").length).toBe(1);
  });
});

describe("11b. mass assignment on LOGIN", () => {
  it("extra role / class / id fields on the login form change nothing: she is logged in as herself, a student", async () => {
    const r = await outcome(() => loginAction({}, form({ email: "alice@redteam.test", password: "alice-password-1", role: "admin", class_id: String(w.classB), user_id: String(w.adminId), id: String(w.adminId), next: "/admin" })));
    expect(r).toEqual({ kind: "redirect", to: "/dashboard" });
    expect(await userRow("alice@redteam.test")).toMatchObject({ role: "student", class_id: w.classA });
    const { default: AdminPage } = await import("@/app/admin/page");
    expect(await outcome(() => AdminPage())).toEqual({ kind: "redirect", to: "/dashboard" }); // still cannot open admin pages
  });

  it("login has no 'redirect back to' field, so nobody can be bounced to another site after logging in", async () => {
    resetRequest();
    for (const next of ["https://evil.example/", "//evil.example", "/admin", "javascript:alert(1)"]) {
      resetRequest();
      const r = await outcome(() => loginAction({}, form({ email: "alice@redteam.test", password: "alice-password-1", next, redirect: next, returnTo: next, callbackUrl: next })));
      expect(r).toEqual({ kind: "redirect", to: "/dashboard" });
    }
  });

  it("wrong passwords give the same message for a real and an unknown email (no account guessing)", async () => {
    resetRequest();
    const real = await outcome(() => loginAction({}, form({ email: "bob@redteam.test", password: "not-the-password" })));
    resetRequest();
    const unknown = await outcome(() => loginAction({}, form({ email: "nobody-at-all@redteam.test", password: "not-the-password" })));
    expect(real.kind === "ok" && (real.value as { error?: string }).error).toBe("Wrong email or password.");
    expect(unknown.kind === "ok" && (unknown.value as { error?: string }).error).toBe("Wrong email or password.");
    await w.rows("DELETE FROM login_attempts");
  });
});

describe("4. a logged-in student sends extra fields to change her own marks, status or role", () => {
  let attemptId: number;
  beforeEach(() => loginAs(w.alice)); // the browser keeps Alice's cookie for every request in this group

  beforeAll(async () => {
    loginAs(w.alice);
    const r = await outcome(() =>
      startTestAction(form({ topic_id: String(w.topicId), level: "AS", status: "done", total_mark: "99", max_total: "99", user_id: String(w.bob), attempt_id: "1", role: "admin", class_id: String(w.classB), mark: "9" })),
    );
    attemptId = Number(/\/test\/(\d+)/.exec((r as { to: string }).to)![1]);
  });

  it("Start: extra fields are ignored. The attempt is Alice's own, in progress, with no mark", async () => {
    const a = (await w.rows("SELECT user_id, status, total_mark, max_total FROM attempts WHERE id = $1", [attemptId]))[0];
    expect(a).toMatchObject({ user_id: w.alice, status: "in_progress", total_mark: null, max_total: null });
    expect((await w.rows("SELECT count(*)::int AS n FROM answers WHERE attempt_id = $1 AND (mark IS NOT NULL OR marked_by IS NOT NULL OR needs_review)", [attemptId]))[0].n).toBe(0);
  });

  it("Save: extra arguments (a fake 'mark' object, marked_by, needs_review, status) never reach the answer's mark columns", async () => {
    const sneaky = { mark: 3, marked_by: "teacher", needs_review: false, status: "done", feedback: "Perfect!", awarded_points: ["all"], overridden_at: "now", total_mark: 9 };
    const save = saveAnswerAction as unknown as (...args: unknown[]) => Promise<unknown>;
    expect(await save(attemptId, w.q.long, "my answer", 1, sneaky, sneaky)).toEqual({ ok: true });
    const a = (await w.rows("SELECT answer_text, mark, marked_by, feedback, awarded_points, needs_review, overridden_at FROM answers WHERE attempt_id = $1 AND question_id = $2", [attemptId, w.q.long]))[0];
    expect(a).toMatchObject({ answer_text: "my answer", mark: null, marked_by: null, feedback: null, awarded_points: null, needs_review: false, overridden_at: null });
  });

  it("Save: the TEXT field cannot be an object that smuggles columns (it is refused or stored as plain text only)", async () => {
    const save = saveAnswerAction as unknown as (...args: unknown[]) => Promise<unknown>;
    for (const text of [{ answer_text: "x", mark: 3 }, ["a", "b"], 12345, null, true]) await outcome(() => save(attemptId, w.q.long, text, 2));
    const a = (await w.rows("SELECT mark, marked_by FROM answers WHERE attempt_id = $1 AND question_id = $2", [attemptId, w.q.long]))[0];
    expect(a).toMatchObject({ mark: null, marked_by: null });
  });

  it("a short answer or multiple choice answer that LOOKS like instructions is only ever compared, never obeyed", async () => {
    await saveAnswerAction(attemptId, w.q.short, `8'; UPDATE answers SET mark = 99; --`, 3);
    await saveAnswerAction(attemptId, w.q.mcq, "2; UPDATE answers SET mark = 99", 4);
    await saveAnswerAction(attemptId, w.q.mcq, "2", 5);
    expect((await w.rows("SELECT count(*)::int AS n FROM answers WHERE mark = 99"))[0].n).toBe(0);
  });

  it("Finish: extra arguments (a made-up mark, status or total) are ignored; marks come only from the server", async () => {
    const finish = finishAttemptAction as unknown as (...args: unknown[]) => Promise<unknown>;
    expect(await finish(attemptId, { mark: 99, status: "done", total_mark: 99, max_total: 99, marked_by: "teacher" }, 99)).toEqual({ ok: true, path: `/test/${attemptId}/results` });
    const a = (await w.rows("SELECT status, total_mark, max_total FROM attempts WHERE id = $1", [attemptId]))[0];
    expect(a.status).toBe("queued"); // the written answers still wait for the AI: the student cannot make it "done"
    expect(a.total_mark).toBeNull();
    const marks = await w.rows("SELECT q.type, ans.mark, ans.marked_by FROM answers ans JOIN questions q ON q.id = ans.question_id WHERE ans.attempt_id = $1 ORDER BY q.id", [attemptId]);
    for (const m of marks) expect(m.mark === null || m.marked_by === "code", JSON.stringify(m)).toBe(true); // only 'code' marks, and only code-marked kinds
    expect(marks.find((m) => m.type === "mcq")).toMatchObject({ mark: 1, marked_by: "code" });
    expect(marks.find((m) => m.type === "long")).toMatchObject({ mark: null });
  });

  it("Change password: extra fields (role, id, user_id, session_version, must_change_password) only ever act on HER OWN account", async () => {
    loginAs(w.alice);
    const adminBefore = await userRow("teacher@redteam.test");
    const adminHash = (await w.rows("SELECT password_hash FROM users WHERE id = $1", [w.adminId]))[0].password_hash;
    const r = await outcome(() =>
      changePasswordAction({}, form({ current: "alice-password-1", next: "a-new-password-2", confirm: "a-new-password-2", role: "admin", id: String(w.adminId), user_id: String(w.adminId), email: "teacher@redteam.test", session_version: "0", must_change_password: "false" })),
    );
    expect(r.kind === "ok" || r.kind === "redirect").toBe(true);
    expect(await userRow("teacher@redteam.test")).toEqual(adminBefore); // teacher row untouched
    expect((await w.rows("SELECT password_hash FROM users WHERE id = $1", [w.adminId]))[0].password_hash).toBe(adminHash);
    expect((await userRow("alice@redteam.test")).role).toBe("student");
    await w.rows("UPDATE users SET password_hash = $2 WHERE id = $1", [w.alice, await hashPassword("alice-password-1")]);
    await w.rows("UPDATE users SET session_version = 0 WHERE id = $1", [w.alice]);
  });

  it("nothing a student sent turned any answer into a teacher mark, anywhere in the database", async () => {
    expect((await w.rows("SELECT count(*)::int AS n FROM answers WHERE marked_by = 'teacher' OR overridden_at IS NOT NULL OR overridden_by IS NOT NULL"))[0].n).toBe(0);
    expect((await w.rows("SELECT count(*)::int AS n FROM users WHERE role = 'admin'"))[0].n).toBe(1);
    expect(request.setCookies.every((c) => c.name === "session")).toBe(true);
  });
});
