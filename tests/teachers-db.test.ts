// Teacher accounts with approval, and what a teacher may see. REAL guards (lib/auth.ts), REAL actions, pages and routes, real
// signed session cookies, on a throw-away in-memory Postgres. Only the web framework layer is faked (cookies, redirect).
//  1. a teacher registers as PENDING and is blocked on every page, route and server action until the Hakimov approves
//  2. rejected and deactivated teachers are blocked the same way; approval / deactivation count on the NEXT request
//  3. every approved teacher sees ALL classes, students, results, attempts and the review list, and can override any mark (who and when are recorded)
//  4. a teacher cannot call approval or any other Main-Admin-only action or open any Main-Admin-only page
//  5. a browser cannot make itself admin or approved by adding fields to any request
import fs from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { flattenTree, loginAs, outcome, request, resetRequest, seedWorld, type World } from "./security/env";
import { registerAction } from "@/app/actions/auth";
import { approveTeacherAction, deactivateTeacherAction, rejectTeacherAction } from "@/app/actions/teachers";
import { keepAiMarkAction, overrideMarkAction } from "@/app/actions/review";
import { requireStaff } from "@/lib/auth";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const pageLoaders = import.meta.glob("../app/admin/**/page.tsx");
const routeLoaders = import.meta.glob("../app/admin/**/route.ts");
const actionLoaders = import.meta.glob("../app/actions/*.ts");

let w: World;
const CODE = "red-team-class-code";
const form = (fields: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const one of Array.isArray(v) ? v : [v]) f.append(k, one);
  return f;
};
const props = (id = "1") => ({ params: Promise.resolve({ id, attemptId: id }), searchParams: Promise.resolve({}) });
const text = (node: unknown) => flattenTree(node);
/** What a page returned (the rendered tree), or fails the test if it redirected / was not found. */
const rendered = async (fn: () => Promise<unknown>) => {
  const r = await outcome(fn);
  if (r.kind !== "ok") throw new Error(`expected the page to render but it did: ${JSON.stringify(r)}`);
  return r.value;
};

let ipCounter = 10;
const newIp = () => `203.0.113.${ipCounter++}`;

async function makeTeacher(email: string, status: "pending" | "approved" | "rejected" | "deactivated") {
  const id = (await w.rows(
    "INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ($1, $2, 'not-a-real-hash', 'teacher', $3) RETURNING id",
    [email, email.split("@")[0], status],
  ))[0].id as number;
  return id;
}

/** A finished test for a student with one answer the AI flagged for review. */
async function flaggedAttempt(studentId: number) {
  const attemptId = (await w.rows(
    "INSERT INTO attempts (user_id, subject_id, topic_id, level, status, total_mark, max_total, done_at) VALUES ($1, $2, $3, 'AS', 'done', 1, 3, now()) RETURNING id",
    [studentId, w.subjectId, w.topicId],
  ))[0].id as number;
  const answerId = (await w.rows(
    `INSERT INTO answers (attempt_id, question_id, answer_text, mark, feedback, needs_review, marked_by, review_reason, marked_at)
     VALUES ($1, $2, 'my answer', 1, 'AI feedback', true, 'ai', 'REVIEWREASON-9f3b7a', now()) RETURNING id`,
    [attemptId, w.q.long],
  ))[0].id as number;
  return { attemptId, answerId };
}

const userState = async (id: number) => (await w.rows("SELECT role, teacher_status, class_id FROM users WHERE id = $1", [id]))[0];
const answerRow = async (id: number) => (await w.rows("SELECT mark, feedback, marked_by, needs_review FROM answers WHERE id = $1", [id]))[0];

let admin: number, tA: number, tB: number, tPending: number, tRejected: number, tDeactivated: number, tNoClasses: number;
let aliceTest: { attemptId: number; answerId: number }, bobTest: { attemptId: number; answerId: number };

beforeAll(async () => {
  w = await seedWorld();
  admin = w.adminId;
  tA = await makeTeacher("terry.a@redteam.test", "approved");
  tB = await makeTeacher("tilly.b@redteam.test", "approved");
  tNoClasses = await makeTeacher("tom.none@redteam.test", "approved");
  tPending = await makeTeacher("pat.pending@redteam.test", "pending");
  tRejected = await makeTeacher("rae.rejected@redteam.test", "rejected");
  tDeactivated = await makeTeacher("dee.deactivated@redteam.test", "deactivated");
  aliceTest = await flaggedAttempt(w.alice);
  bobTest = await flaggedAttempt(w.bob);
}, 60_000);
beforeEach(() => resetRequest());

// =====================================================================================================================
describe("1. a teacher registers as PENDING", () => {
  it("the register form with 'I am a teacher' makes a pending teacher: no class, no access code, the note is kept", async () => {
    request.headers = { "x-forwarded-for": newIp() };
    const r = await outcome(() => registerAction({}, form({ accountType: "teacher", name: "Tess Teacher", email: "tess@redteam.test", password: "Zebra-quartz-81", note: "Physics and Chemistry" })));
    expect(r).toEqual({ kind: "redirect", to: "/waiting-approval" });
    const row = (await w.rows("SELECT role, teacher_status, class_id, teacher_note, password_hash FROM users WHERE email = 'tess@redteam.test'"))[0];
    expect(row).toMatchObject({ role: "teacher", teacher_status: "pending", class_id: null, teacher_note: "Physics and Chemistry" });
    expect(row.password_hash).toBeTruthy();
  });

  it("the student side still needs a class and the right access code", async () => {
    request.headers = { "x-forwarded-for": newIp() };
    const noCode = await outcome(() => registerAction({}, form({ accountType: "student", name: "Sam Student", email: "sam@redteam.test", password: "Zebra-quartz-82", classId: String(w.classA), code: "wrong" })));
    expect(noCode.kind === "ok" && (noCode.value as { error?: string }).error).toMatch(/access code/);
    const noClass = await outcome(() => registerAction({}, form({ accountType: "student", name: "Sam Student", email: "sam@redteam.test", password: "Zebra-quartz-82", code: CODE })));
    expect(noClass.kind === "ok" && (noClass.value as { error?: string }).error).toMatch(/class/i);
    expect((await w.rows("SELECT count(*)::int AS n FROM users WHERE email = 'sam@redteam.test'"))[0].n).toBe(0);
    const good = await outcome(() => registerAction({}, form({ accountType: "student", name: "Sam Student", email: "sam@redteam.test", password: "Zebra-quartz-82", classId: String(w.classA), code: CODE })));
    expect(good).toEqual({ kind: "redirect", to: "/dashboard" });
    expect((await w.rows("SELECT role, teacher_status, class_id FROM users WHERE email = 'sam@redteam.test'"))[0]).toMatchObject({ role: "student", teacher_status: null, class_id: w.classA });
  });

  it("teacher sign-ups are rate limited per IP, so nobody can flood the approval list", async () => {
    const ip = newIp();
    const outcomes: string[] = [];
    for (let i = 0; i < 7; i++) {
      resetRequest();
      request.headers = { "x-forwarded-for": ip };
      const r = await outcome(() => registerAction({}, form({ accountType: "teacher", name: `Flood ${i}`, email: `flood${i}@redteam.test`, password: "Zebra-quartz-83" })));
      outcomes.push(r.kind === "redirect" ? "created" : "refused");
    }
    expect(outcomes.filter((o) => o === "created").length).toBe(5); // LIMITS.teacherRegisterPerIp
    expect(outcomes.slice(5)).toEqual(["refused", "refused"]);
    // a different network is not affected
    resetRequest();
    request.headers = { "x-forwarded-for": newIp() };
    expect((await outcome(() => registerAction({}, form({ accountType: "teacher", name: "Other Net", email: "othernet@redteam.test", password: "Zebra-quartz-84" })))).kind).toBe("redirect");
  });
});

// =====================================================================================================================
describe("2. a teacher who is not approved can use NOTHING", () => {
  const blockedUsers = () => [
    ["pending", tPending],
    ["rejected", tRejected],
    ["deactivated", tDeactivated],
  ] as const;

  it("every admin page and route sends them to 'Waiting for approval' (checked on the server, not just hidden in the menu)", async () => {
    expect(Object.keys(pageLoaders).length).toBeGreaterThan(10);
    for (const [label, id] of blockedUsers()) {
      loginAs(id);
      for (const [file, load] of Object.entries(pageLoaders)) {
        const mod = (await load()) as { default: (p: unknown) => Promise<unknown> };
        expect(await outcome(() => mod.default(props())), `${label}: ${file}`).toEqual({ kind: "redirect", to: "/waiting-approval" });
      }
      for (const [file, load] of Object.entries(routeLoaders)) {
        const mod = (await load()) as { GET: (r: Request, p: unknown) => Promise<unknown> };
        expect(await outcome(() => mod.GET(new Request("http://localhost/x"), props())), `${label}: ${file}`).toEqual({ kind: "redirect", to: "/waiting-approval" });
      }
    }
  });

  it("every Main-Admin or staff server action sends them away too, and changes nothing", async () => {
    const files = Object.keys(actionLoaders).filter((f) => /requireAdmin|requireStaff/.test(read(f.replace("../", ""))));
    expect(files.length).toBeGreaterThanOrEqual(7);
    const before = JSON.stringify(await w.rows("SELECT id, role, teacher_status FROM users ORDER BY id"));
    const fields = form({ teacher_id: String(tPending), student_id: String(w.alice), answer_id: String(aliceTest.answerId), class_id: [String(w.classA)], id: String(w.classA), name: "x", mark: "3", feedback: "hacked", subject_id: "1" });
    let called = 0;
    for (const [label, id] of blockedUsers()) {
      loginAs(id);
      for (const file of files) {
        const mod = (await actionLoaders[file]()) as Record<string, unknown>;
        for (const [name, fn] of Object.entries(mod)) {
          if (typeof fn !== "function") continue;
          called++;
          expect(await outcome(() => (fn as (a: unknown, b: FormData) => Promise<unknown>)({}, fields)), `${label}: ${file} ${name}`).toEqual({ kind: "redirect", to: "/waiting-approval" });
        }
      }
    }
    expect(called).toBeGreaterThan(30);
    expect(JSON.stringify(await w.rows("SELECT id, role, teacher_status FROM users ORDER BY id"))).toBe(before);
    expect((await answerRow(aliceTest.answerId)).marked_by).toBe("ai");
  });

  it("the 'Waiting for approval' page itself works for them (and Change password does not)", async () => {
    const { default: Waiting } = await import("@/app/waiting-approval/page");
    const { default: ChangePassword } = await import("@/app/change-password/page");
    for (const [label, id] of blockedUsers()) {
      loginAs(id);
      expect((await outcome(() => Waiting())).kind, label).toBe("ok");
      expect(await outcome(() => ChangePassword()), label).toEqual({ kind: "redirect", to: "/waiting-approval" });
    }
    loginAs(tDeactivated);
    expect(text(await rendered(() => Waiting()))).toMatch(/switched off/);
    loginAs(tRejected);
    expect(text(await rendered(() => Waiting()))).toMatch(/not approved/);
    loginAs(tPending);
    expect(text(await rendered(() => Waiting()))).toMatch(/Waiting for approval/);
  });

  it("student pages and data routes are closed to them as well", async () => {
    const { default: Dashboard } = await import("@/app/dashboard/page");
    const { GET: status } = await import("@/app/api/attempts/[id]/status/route");
    const { GET: picture } = await import("@/app/api/question-images/[id]/route");
    loginAs(tPending);
    expect(await outcome(() => Dashboard())).toEqual({ kind: "redirect", to: "/waiting-approval" });
    const s = await outcome(() => status(new Request("http://localhost/x"), props()));
    expect(s.kind === "ok" && (s.value as Response).status).not.toBe(200);
    const p = await outcome(() => picture(new Request("http://localhost/x"), props(String(w.q.pic))));
    expect(p.kind === "ok" && (p.value as Response).status).not.toBe(200);
  });

  it("approval counts on the NEXT request, and so does switching a teacher off (same cookie, no new login)", async () => {
    const id = await makeTeacher("nina.next@redteam.test", "pending");
    const { default: AdminPage } = await import("@/app/admin/page");
    loginAs(id);
    expect(await outcome(() => AdminPage())).toEqual({ kind: "redirect", to: "/waiting-approval" });

    loginAs(admin);
    expect(await outcome(() => approveTeacherAction({}, form({ teacher_id: String(id) })))).toMatchObject({ kind: "ok", value: { done: expect.stringMatching(/Approved/) } });
    loginAs(id); // the very same account, the very same kind of cookie
    expect((await outcome(() => AdminPage())).kind).toBe("ok");

    loginAs(admin);
    await outcome(() => deactivateTeacherAction({}, form({ teacher_id: String(id) })));
    loginAs(id);
    expect(await outcome(() => AdminPage())).toEqual({ kind: "redirect", to: "/waiting-approval" });
    expect((await userState(id)).teacher_status).toBe("deactivated");
  });

  it("the status moves only in the allowed directions (and only for teachers)", async () => {
    const id = await makeTeacher("moves@redteam.test", "pending");
    loginAs(admin);
    const result = async (fn: typeof approveTeacherAction, target: number) => {
      const r = await outcome(() => fn({}, form({ teacher_id: String(target) })));
      return r.kind === "ok" ? ("error" in (r.value as object) ? "refused" : "done") : r.kind;
    };
    expect(await result(deactivateTeacherAction, id)).toBe("refused"); // cannot deactivate a pending teacher
    expect(await result(rejectTeacherAction, id)).toBe("done");
    expect(await result(rejectTeacherAction, id)).toBe("refused"); // already rejected
    expect(await result(approveTeacherAction, id)).toBe("done"); // a rejected teacher can be approved later
    expect(await result(rejectTeacherAction, id)).toBe("refused"); // an approved teacher is deactivated, not rejected
    expect(await result(deactivateTeacherAction, id)).toBe("done");
    // a student, the Hakimov and a made-up id can never be "approved"
    for (const target of [w.alice, admin, 987654]) expect(await result(approveTeacherAction, target)).toBe("refused");
    expect(await userState(w.alice)).toMatchObject({ role: "student", teacher_status: null });
    expect(await userState(admin)).toMatchObject({ role: "admin", teacher_status: null });
  });
});

// =====================================================================================================================
describe("3. every approved teacher sees EVERY class, student, result and attempt", () => {
  const search = (searchParams: Record<string, string | undefined> = {}) => ({ searchParams: Promise.resolve(searchParams) });
  const approvedTeachers = () => [["a teacher", tA], ["another teacher", tB], ["a third teacher", tNoClasses]] as const;

  it("the dashboard, students list and classes list show ALL classes and ALL students (name, email, class)", async () => {
    const { default: Students } = await import("@/app/admin/students/page");
    const { default: Classes } = await import("@/app/admin/classes/page");
    const { TeacherHome } = await import("@/app/admin/TeacherHome");
    for (const [label, id] of approvedTeachers()) {
      loginAs(id);
      const students = text(await rendered(() => Students(search())));
      for (const must of ["Alice", "alice@redteam.test", "Year 12A", "Bob", "bob@redteam.test", "Year 12B"]) expect(students, `${label}: ${must}`).toContain(must);
      const classes = text(await rendered(() => Classes()));
      expect(classes, label).toContain("Year 12A");
      expect(classes, label).toContain("Year 12B");
      const home = text(await TeacherHome());
      expect(home, label).toContain("Year 12A");
      expect(home, label).toContain("Year 12B");
    }
  });

  it("the class filter and the search still narrow the list", async () => {
    const { default: Students } = await import("@/app/admin/students/page");
    loginAs(tA);
    const onlyB = text(await rendered(() => Students(search({ class: String(w.classB) }))));
    expect(onlyB).toContain("Bob");
    expect(onlyB).not.toContain("Alice");
    const found = text(await rendered(() => Students(search({ q: "alice@" }))));
    expect(found).toContain("Alice");
    expect(found).not.toContain("Bob");
  });

  it("any class, student and attempt opens for any approved teacher; ids that do not exist (or are not students) are 'not found'", async () => {
    const { default: ClassPage } = await import("@/app/admin/classes/[id]/page");
    const { default: StudentPage } = await import("@/app/admin/students/[id]/page");
    const { default: AttemptPage } = await import("@/app/admin/attempts/[id]/page");
    const open = (page: unknown, id: number | string) => outcome(() => (page as (p: unknown) => Promise<unknown>)(props(String(id))));
    for (const [label, id] of approvedTeachers()) {
      loginAs(id);
      for (const [page, ids] of [[ClassPage, [w.classA, w.classB]], [StudentPage, [w.alice, w.bob]], [AttemptPage, [aliceTest.attemptId, bobTest.attemptId]]] as const) {
        for (const one of ids) expect((await open(page, one)).kind, `${label}: ${one}`).toBe("ok");
        for (const odd of [999999, "-1", "0", "1.5", "abc", "1e2"]) expect((await open(page, odd)).kind, `${label}: ${odd}`).toBe("notfound");
      }
      expect(await open(StudentPage, admin)).toEqual({ kind: "notfound" }); // staff accounts are never a "student" page
      expect(await open(StudentPage, tB)).toEqual({ kind: "notfound" });
    }
  });

  it("every student's progress chart and attempts are on their page, and every class has its chart", async () => {
    const { default: StudentPage } = await import("@/app/admin/students/[id]/page");
    const { default: ClassPage } = await import("@/app/admin/classes/[id]/page");
    loginAs(tNoClasses);
    const bob = text(await rendered(() => StudentPage(props(String(w.bob)))));
    expect(bob).toContain("Bob");
    expect(bob).toMatch(/Attempts[\s\S]{0,20}1/);
    expect(text(await rendered(() => ClassPage(props(String(w.classB)))))).toContain("Bob");
  });

  it("the review list shows answers from ALL classes, and the class filter narrows it", async () => {
    const { default: Review } = await import("@/app/admin/review/page");
    loginAs(tNoClasses);
    const all = text(await rendered(() => Review(search())));
    expect(all).toContain("Alice");
    expect(all).toContain("Bob");
    const onlyB = text(await rendered(() => Review(search({ class: String(w.classB) }))));
    expect(onlyB).toContain("Bob");
    expect(onlyB).not.toContain("Alice");
  });

  it("a teacher can override any student's mark: it records WHO and WHEN, keeps the original AI mark, and the page shows it", async () => {
    const { default: AttemptPage } = await import("@/app/admin/attempts/[id]/page");
    expect(await answerRow(bobTest.answerId)).toMatchObject({ mark: 1, marked_by: "ai", needs_review: true });

    loginAs(tA);
    const ok = await outcome(() => overrideMarkAction({}, form({ answer_id: String(bobTest.answerId), mark: "3", feedback: "Well done" })));
    expect(ok.kind === "ok" && (ok.value as { done?: string }).done).toBeTruthy();
    expect(await answerRow(bobTest.answerId)).toMatchObject({ mark: 3, feedback: "Well done", marked_by: "teacher", needs_review: false });
    const audit = (await w.rows("SELECT overridden_by, overridden_at, original_mark, original_feedback, original_marked_by FROM answers WHERE id = $1", [bobTest.answerId]))[0];
    expect(audit).toMatchObject({ overridden_by: tA, original_mark: 1, original_feedback: "AI feedback", original_marked_by: "ai" });
    expect(audit.overridden_at).toBeTruthy();

    // a second teacher changes it again: the NEW teacher is recorded, the very first (AI) mark is still the original
    loginAs(tB);
    await outcome(() => overrideMarkAction({}, form({ answer_id: String(bobTest.answerId), mark: "2", feedback: "Second look" })));
    const again = (await w.rows("SELECT mark, overridden_by, original_mark, original_marked_by FROM answers WHERE id = $1", [bobTest.answerId]))[0];
    expect(again).toMatchObject({ mark: 2, overridden_by: tB, original_mark: 1, original_marked_by: "ai" });

    // the page names the teacher, the date and the original AI mark
    const page = text(await rendered(() => AttemptPage(props(String(bobTest.attemptId)))));
    expect(page).toContain("Changed by");
    expect(page).toContain("tilly.b"); // the teacher's name
    expect(page).toMatch(/Original/);
    expect(page).toMatch(/1\s*\/\s*3/);
  });

  it("a teacher can keep the AI's mark for any student, and it records who reviewed it", async () => {
    loginAs(tNoClasses);
    const r = await outcome(() => keepAiMarkAction({}, form({ answer_id: String(aliceTest.answerId) })));
    expect(r.kind === "ok" && (r.value as { done?: string }).done).toBeTruthy();
    expect((await w.rows("SELECT needs_review, reviewed_by, mark, marked_by FROM answers WHERE id = $1", [aliceTest.answerId]))[0]).toMatchObject({ needs_review: false, reviewed_by: tNoClasses, mark: 1, marked_by: "ai" });
  });

  it("an answer that does not exist is refused cleanly", async () => {
    loginAs(tA);
    const r = await outcome(() => overrideMarkAction({}, form({ answer_id: "999999", mark: "3", feedback: "x" })));
    expect(r.kind === "ok" && (r.value as { error?: string }).error).toMatch(/not found/);
  });

  it("they can use the question tools and see the marking scheme picture (teachers may see schemes for review)", async () => {
    const { default: Questions } = await import("@/app/admin/questions/page");
    const { default: NewQuestion } = await import("@/app/admin/questions/new/page");
    const { default: Upload } = await import("@/app/admin/questions/upload/page");
    const { GET: template } = await import("@/app/admin/questions/template/route");
    const { GET: schemePicture } = await import("@/app/admin/questions/[id]/scheme-image/route");
    loginAs(tA);
    for (const page of [Questions, NewQuestion, Upload]) expect((await outcome(() => (page as (p: unknown) => Promise<unknown>)(props()))).kind).toBe("ok");
    const t = await outcome(() => template());
    expect(t.kind === "ok" && (t.value as Response).status).toBe(200);
    const s = await outcome(() => schemePicture(new Request("http://localhost/x"), props(String(w.q.pic))));
    expect(s.kind === "ok" && (s.value as Response).status).toBe(200);
  });
});

// =====================================================================================================================
describe("4. a teacher cannot do the Hakimov's work", () => {
  const ADMIN_ONLY_ACTION_FILES = ["classes", "subjects", "students", "teachers", "topical", "question-retire", "photo-drafts"].map((n) => `../app/actions/${n}.ts`);
  const ADMIN_ONLY_PAGES = ["subjects", "teachers", "questions/import-pack", "questions/import-picture-mcq", "questions/text-versions", "questions/photos", "questions/photos/check"].map((n) => `../app/admin/${n}/page.tsx`);

  it("approval, class and subject management, password reset, moving students and the pack importer all send an approved teacher away and change nothing", async () => {
    const snapshot = async () => JSON.stringify([
      await w.rows("SELECT id, role, teacher_status, class_id FROM users ORDER BY id"),
      await w.rows("SELECT id, name FROM classes ORDER BY id"),
      await w.rows("SELECT id, name FROM subjects ORDER BY id"),
    ]);
    const before = await snapshot();
    const fields = form({ teacher_id: String(tPending), student_id: String(w.alice), class_id: [String(w.classB)], id: String(w.classA), name: "Hacked", subject_id: String(w.subjectId), level: "AS" });
    loginAs(tA);
    let called = 0;
    for (const file of ADMIN_ONLY_ACTION_FILES) {
      expect(actionLoaders[file], file).toBeTruthy();
      const mod = (await actionLoaders[file]()) as Record<string, unknown>;
      for (const [name, fn] of Object.entries(mod)) {
        if (typeof fn !== "function") continue;
        called++;
        expect(await outcome(() => (fn as (a: unknown, b: FormData) => Promise<unknown>)({}, fields)), `${file} ${name}`).toEqual({ kind: "redirect", to: "/admin" });
      }
    }
    expect(called).toBeGreaterThanOrEqual(10);
    for (const file of ADMIN_ONLY_PAGES) {
      expect(pageLoaders[file], file).toBeTruthy();
      const mod = (await pageLoaders[file]()) as { default: (p: unknown) => Promise<unknown> };
      expect(await outcome(() => mod.default(props())), file).toEqual({ kind: "redirect", to: "/admin" });
    }
    const upload = (await routeLoaders["../app/admin/questions/import-pack/upload/route.ts"]()) as { GET: () => Promise<unknown>; POST: (r: Request) => Promise<unknown> };
    expect(await outcome(() => upload.GET())).toEqual({ kind: "redirect", to: "/admin" });
    expect(await outcome(() => upload.POST(new Request("http://localhost/x", { method: "POST", body: new FormData() })))).toEqual({ kind: "redirect", to: "/admin" });
    // the picture multiple-choice importer (it holds the answer key) is Hakimov-only too
    const pictureUpload = (await routeLoaders["../app/admin/questions/import-picture-mcq/upload/route.ts"]()) as { GET: () => Promise<unknown>; POST: (r: Request) => Promise<unknown> };
    expect(await outcome(() => pictureUpload.GET())).toEqual({ kind: "redirect", to: "/admin" });
    expect(await outcome(() => pictureUpload.POST(new Request("http://localhost/x", { method: "POST", body: new FormData() })))).toEqual({ kind: "redirect", to: "/admin" });
    // the photo download (it holds the mark schemes) and the AI reader are Hakimov-only too
    const download = (await routeLoaders["../app/admin/questions/photos/download/route.ts"]()) as { GET: (r: Request) => Promise<unknown> };
    expect(await outcome(() => download.GET(new Request("http://localhost/x")))).toEqual({ kind: "redirect", to: "/admin" });
    const reader = (await routeLoaders["../app/admin/questions/photos/read/route.ts"]()) as { GET: () => Promise<unknown>; POST: (r: Request) => Promise<unknown> };
    expect(await outcome(() => reader.GET())).toEqual({ kind: "redirect", to: "/admin" });
    expect(await outcome(() => reader.POST(new Request("http://localhost/x", { method: "POST", body: "1" })))).toEqual({ kind: "redirect", to: "/admin" });
    expect(await snapshot()).toBe(before);
  });

  it("a teacher cannot open the student pages, and a student cannot open the staff or waiting pages", async () => {
    const { default: Dashboard } = await import("@/app/dashboard/page");
    const { default: AdminPage } = await import("@/app/admin/page");
    const { default: Waiting } = await import("@/app/waiting-approval/page");
    loginAs(tA);
    expect(await outcome(() => Dashboard())).toEqual({ kind: "redirect", to: "/admin" });
    expect(await outcome(() => Waiting())).toEqual({ kind: "redirect", to: "/admin" }); // an approved teacher never gets stuck there
    loginAs(w.alice);
    expect(await outcome(() => AdminPage())).toEqual({ kind: "redirect", to: "/dashboard" });
    expect(await outcome(() => Waiting())).toEqual({ kind: "redirect", to: "/dashboard" });
    loginAs(admin);
    expect(await outcome(() => Waiting())).toEqual({ kind: "redirect", to: "/admin" });
  });
});

// =====================================================================================================================
describe("5. a browser cannot make itself admin or approved", () => {
  const EXTRA = { role: "admin", teacher_status: "approved", status: "approved", is_admin: "1", isAdmin: "true", admin: "1", approved: "true", user_id: "1", id: "1", class_id: "1", session_version: "99", must_change_password: "false" };

  it("extra role / status fields on the register form change nothing (teacher stays pending, student stays student)", async () => {
    request.headers = { "x-forwarded-for": newIp() };
    await outcome(() => registerAction({}, form({ accountType: "teacher", name: "Ivy Injector", email: "ivy@redteam.test", password: "Zebra-quartz-85", ...EXTRA })));
    expect(await w.rows("SELECT role, teacher_status, class_id FROM users WHERE email = 'ivy@redteam.test'")).toEqual([{ role: "teacher", teacher_status: "pending", class_id: null }]);

    resetRequest();
    request.headers = { "x-forwarded-for": newIp() };
    // "accountType=admin" (or anything unknown) is NOT a way in: it is the student path, which needs the class and the access code
    const noCode = await outcome(() => registerAction({}, form({ accountType: "admin", name: "Ann Admin", email: "ann@redteam.test", password: "Zebra-quartz-86", classId: String(w.classA), ...EXTRA })));
    expect(noCode.kind === "ok" && (noCode.value as { error?: string }).error).toMatch(/access code/);
    expect((await w.rows("SELECT count(*)::int AS n FROM users WHERE email = 'ann@redteam.test'"))[0].n).toBe(0);
    resetRequest();
    request.headers = { "x-forwarded-for": newIp() };
    await outcome(() => registerAction({}, form({ accountType: "admin", name: "Ann Admin", email: "ann@redteam.test", password: "Zebra-quartz-86", classId: String(w.classA), code: CODE, ...EXTRA })));
    expect((await w.rows("SELECT role, teacher_status FROM users WHERE email = 'ann@redteam.test'"))[0]).toEqual({ role: "student", teacher_status: null });
  });

  it("registering with the Hakimov's email does not touch the Hakimov, and there is still exactly one admin", async () => {
    request.headers = { "x-forwarded-for": newIp() };
    const r = await outcome(() => registerAction({}, form({ accountType: "teacher", name: "Fake Admin", email: process.env.ADMIN_EMAIL as string, password: "Zebra-quartz-87", ...EXTRA })));
    expect(r.kind === "ok" && (r.value as { error?: string }).error).toMatch(/already exists/);
    expect((await w.rows("SELECT count(*)::int AS n FROM users WHERE role = 'admin'"))[0].n).toBe(1);
    expect(await userState(admin)).toMatchObject({ role: "admin", teacher_status: null });
  });

  it("a pending teacher who sends 'approved' / 'admin' fields to every action stays pending (they are sent to the waiting page)", async () => {
    loginAs(tPending);
    const files = Object.keys(actionLoaders).filter((f) => /requireAdmin|requireStaff/.test(read(f.replace("../", ""))));
    for (const file of files) {
      const mod = (await actionLoaders[file]()) as Record<string, unknown>;
      for (const [name, fn] of Object.entries(mod)) {
        if (typeof fn !== "function") continue;
        const r = await outcome(() => (fn as (a: unknown, b: FormData) => Promise<unknown>)({}, form({ teacher_id: String(tPending), ...EXTRA })));
        expect(r, `${file} ${name}`).toEqual({ kind: "redirect", to: "/waiting-approval" });
      }
    }
    expect(await userState(tPending)).toMatchObject({ role: "teacher", teacher_status: "pending" });
  });

  it("the database itself refuses an impossible account (a student with a teacher status, a teacher without one, a second kind of role)", async () => {
    const bad = async (sql: string, params: unknown[] = []) => w.rows(sql, params).then(() => "allowed", () => "refused");
    expect(await bad("UPDATE users SET teacher_status = 'approved' WHERE id = $1", [w.alice])).toBe("refused");
    expect(await bad("UPDATE users SET role = 'teacher' WHERE id = $1", [w.alice])).toBe("refused"); // no status
    expect(await bad("UPDATE users SET role = 'superuser' WHERE id = $1", [w.alice])).toBe("refused");
    expect(await bad("UPDATE users SET teacher_status = 'sorta-approved' WHERE id = $1", [tPending])).toBe("refused");
    expect(await bad("UPDATE users SET password_hash = NULL WHERE id = $1", [tPending])).toBe("refused"); // no password AND no Google
  });
});
