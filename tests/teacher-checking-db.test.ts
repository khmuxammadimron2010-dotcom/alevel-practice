// Teachers check the tests (the staff side). REAL guards (lib/auth.ts), REAL actions and pages, real signed session cookies,
// on a throw-away in-memory Postgres. Only the web framework layer is faked (cookies, redirect). MARKING_MODE=teacher.
//  1. only the Hakimov chooses which subjects an approved teacher checks
//  2. a finished test goes to every approved teacher of its subject; a subject with no teacher goes to the Hakimov
//  3. other-subject teachers, unapproved teachers, students and visitors are refused on the list, the page and both actions
//  4. mark validation; finishing needs every mark; save for later keeps the test waiting; whoever finishes first marks it
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.MARKING_MODE = "teacher";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { flattenTree, loginAs, logout, outcome, resetRequest, seedWorld, SECRETS, type World } from "./security/env";
import { finishCheckAction, saveCheckDraftAction, type CheckState } from "@/app/actions/checking";
import { saveTeacherSubjectsAction } from "@/app/actions/teachers";
import { keepAiMarkAction, overrideMarkAction } from "@/app/actions/review";
import CheckListPage from "@/app/admin/check/page";
import CheckTestPage from "@/app/admin/check/[attemptId]/page";
import AttemptReviewPage from "@/app/admin/attempts/[id]/page";
import AdminPage from "@/app/admin/page";
import { TeacherHome } from "@/app/admin/TeacherHome";
import { getCheckingSummary, listTestsToCheck, saveCheck, suggestMark } from "@/lib/admin/checking";
import { finishAttempt } from "@/lib/marking/finish";
import { getResultsForUser } from "@/lib/student/attempts";

let w: World;
let admin: number, tCs: number, tCs2: number, tPhysics: number, tNone: number, tPending: number;
let physics: number, maths: number;
let q: { parts: number; fill: number; match: number; physics: number; maths: number };

const form = (fields: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const one of Array.isArray(v) ? v : [v]) f.append(k, one);
  return f;
};
const one = async (sql: string, params: unknown[] = []) => (await w.rows(sql, params))[0];
const value = async <T>(fn: () => Promise<T>): Promise<T> => {
  const r = await outcome(fn);
  if (r.kind !== "ok") throw new Error(`expected a result but got ${JSON.stringify(r)}`);
  return r.value;
};
const listPage = (params: Record<string, string> = {}) => CheckListPage({ searchParams: Promise.resolve(params) });
const testPage = (id: number | string) => CheckTestPage({ params: Promise.resolve({ attemptId: String(id) }) });
const listText = async (params: Record<string, string> = {}) => flattenTree(await value(() => listPage(params)));
const testHtml = async (id: number) => renderToStaticMarkup((await value(() => testPage(id))) as never);

async function makeTeacher(email: string, status = "approved") {
  return (await one("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ($1, $2, 'x', 'teacher', $3) RETURNING id", [
    email, email.split("@")[0], status,
  ])).id as number;
}

async function newSubject(name: string): Promise<{ subjectId: number; topicId: number }> {
  const subjectId = (await one("INSERT INTO subjects (name) VALUES ($1) RETURNING id", [name])).id as number;
  const topicId = (await one("INSERT INTO topics (subject_id, name) VALUES ($1, $2) RETURNING id", [subjectId, `${name} basics`])).id as number;
  return { subjectId, topicId };
}

let minute = 0;
type Answer = { question: number; text?: string; mark?: number | null; markedBy?: string | null; feedback?: string | null; flagged?: boolean };
/** A finished test waiting for a teacher. Later calls are "finished later" (so the list order can be checked). */
async function waitingTest(studentId: number, subjectId: number, answers: Answer[], status = "queued") {
  minute++;
  const id = (await one(
    `INSERT INTO attempts (user_id, subject_id, topic_id, level, status, finished_at, queued_at, max_total)
     VALUES ($1, $2, (SELECT id FROM topics WHERE subject_id = $2 ORDER BY id LIMIT 1), 'AS', $3,
             '2026-11-01T08:00:00Z'::timestamptz + make_interval(mins => $4), '2026-11-01T08:00:00Z'::timestamptz + make_interval(mins => $4), 5)
     RETURNING id`,
    [studentId, subjectId, status, minute],
  )).id as number;
  const answerIds: number[] = [];
  for (const a of answers) {
    answerIds.push((await one(
      "INSERT INTO answers (attempt_id, question_id, answer_text, mark, marked_by, feedback, needs_review) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
      [id, a.question, a.text ?? "", a.mark ?? null, a.markedBy ?? null, a.feedback ?? null, a.flagged ?? false],
    )).id as number);
  }
  return { id, answerIds };
}

const attemptRow = (id: number) => one("SELECT status, total_mark, max_total, checked_by, checked_at, done_at FROM attempts WHERE id = $1", [id]);
const answerRows = (attemptId: number) =>
  w.rows(
    `SELECT mark, feedback, marked_by, needs_review, original_mark, original_feedback, original_marked_by, overridden_by, reviewed_by
       FROM answers WHERE attempt_id = $1 ORDER BY question_id`,
    [attemptId],
  );

/** A standard Computer Science test: long (max 3), short (max 1), mcq (max 1). */
const csTest = (studentId = w.alice) =>
  waitingTest(studentId, w.subjectId, [
    { question: w.q.long, text: "Because there are two voltage levels." },
    { question: w.q.short, text: "8" },
    { question: w.q.mcq, text: "1" },
  ]);
const marks = (answerIds: number[], values: string[], attemptId: number) => {
  const fields: Record<string, string> = { attempt_id: String(attemptId) };
  answerIds.forEach((id, i) => {
    if (values[i] !== undefined) fields[`mark_${id}`] = values[i];
    fields[`feedback_${id}`] = "";
  });
  return fields;
};

beforeAll(async () => {
  w = await seedWorld();
  admin = w.adminId;
  tCs = await makeTeacher("bobur.cs@test.invalid");
  tCs2 = await makeTeacher("dilnoza.cs@test.invalid");
  tPhysics = await makeTeacher("pavel.physics@test.invalid");
  tNone = await makeTeacher("nodir.none@test.invalid");
  tPending = await makeTeacher("petra.pending@test.invalid", "pending");

  const p = await newSubject("Physics");
  const m = await newSubject("Maths");
  physics = p.subjectId;
  maths = m.subjectId;
  const question = async (topicId: number, type: string, text: string, max: number, extra: { options?: string[]; items?: string[]; blanks?: number } = {}) =>
    (await one(
      "INSERT INTO questions (topic_id, level, type, text, options, items, blank_count, max_marks) VALUES ($1, 'AS', $2, $3, $4::jsonb, $5::jsonb, $6, $7) RETURNING id",
      [topicId, type, text, extra.options ? JSON.stringify(extra.options) : null, extra.items ? JSON.stringify(extra.items) : null, extra.blanks ?? null, max],
    )).id as number;
  q = {
    parts: await question(w.topicId, "long", "Numbers.\n(a) Convert FC. [1]\n(b) Explain binary. [2]", 3),
    fill: await question(w.topicId, "fill_blank", "Pressure is in {{1}} and force in {{2}}.", 2, { blanks: 2 }),
    match: await question(w.topicId, "match", "Match them.", 2, { items: ["Force", "Energy"], options: ["joule", "newton"] }),
    physics: await question(p.topicId, "long", "State Newton's first law.", 2),
    maths: await question(m.topicId, "long", "Prove it.", 4),
  };
  await w.db.run("INSERT INTO mark_schemes (question_id, points) VALUES ($1, $2::jsonb)", [q.parts, JSON.stringify([SECRETS.point])]);
  await w.db.run("INSERT INTO mark_schemes (question_id, blanks) VALUES ($1, $2::jsonb)", [q.fill, JSON.stringify([{ accepted: ["Pa"], marks: 1 }, { accepted: ["N"], marks: 1 }])]);
  await w.db.run("INSERT INTO mark_schemes (question_id, pairs) VALUES ($1, $2::jsonb)", [q.match, JSON.stringify([{ option: 1, marks: 1 }, { option: 0, marks: 1 }])]);
}, 60_000);
beforeEach(async () => {
  resetRequest();
  process.env.MARKING_MODE = "teacher";
  await w.db.run("DELETE FROM attempts");
  await w.db.run("DELETE FROM teacher_subjects");
  await w.db.run("UPDATE users SET teacher_status = 'approved' WHERE id = ANY($1::int[])", [[tCs, tCs2, tPhysics, tNone]]);
  await w.db.run("INSERT INTO teacher_subjects (teacher_id, subject_id) VALUES ($1, $3), ($2, $3), ($4, $5)", [tCs, tCs2, w.subjectId, tPhysics, physics]);
});

// =====================================================================================================================
describe("1. only the Hakimov chooses a teacher's subjects", () => {
  const ticks = async (teacher: number) => (await w.rows("SELECT subject_id, assigned_by FROM teacher_subjects WHERE teacher_id = $1 ORDER BY subject_id", [teacher]));
  const save = (teacher: number | string, subjects: (number | string)[]) =>
    saveTeacherSubjectsAction({}, form({ teacher_id: String(teacher), subject_id: subjects.map(String) }));

  it("saves, replaces and clears the ticks, and records who did it", async () => {
    loginAs(admin);
    expect(await value(() => save(tNone, [w.subjectId, maths, maths]))).toEqual({ done: "Saved." });
    expect(await ticks(tNone)).toEqual([{ subject_id: w.subjectId, assigned_by: admin }, { subject_id: maths, assigned_by: admin }]);
    await value(() => save(tNone, [physics]));
    expect(await ticks(tNone)).toEqual([{ subject_id: physics, assigned_by: admin }]);
    await value(() => save(tNone, []));
    expect(await ticks(tNone)).toEqual([]);
    expect(await ticks(tCs)).toHaveLength(1); // other teachers untouched
  });

  it("refuses junk ids, made-up subjects and anybody who is not an approved teacher, changing nothing", async () => {
    loginAs(admin);
    const before = JSON.stringify(await w.rows("SELECT * FROM teacher_subjects ORDER BY teacher_id, subject_id"));
    for (const bad of [["abc"], ["-1"], ["1.5"], ["1e1"], ["999999"], ["99999999999999"], [String(w.subjectId), "0"]]) {
      expect(await value(() => save(tCs, bad)), bad.join()).toHaveProperty("error");
    }
    for (const target of [tPending, w.alice, admin, 987654, "x", "-3"]) {
      expect(await value(() => save(target, [w.subjectId])), String(target)).toHaveProperty("error");
    }
    expect(JSON.stringify(await w.rows("SELECT * FROM teacher_subjects ORDER BY teacher_id, subject_id"))).toBe(before);
  });

  it("a teacher, a pending teacher, a student and a visitor cannot call it", async () => {
    for (const [who, to] of [[tCs, "/admin"], [tPending, "/waiting-approval"], [w.alice, "/dashboard"], [null, "/login"]] as const) {
      if (who === null) logout();
      else loginAs(who);
      expect(await outcome(() => save(tCs, [maths]))).toEqual({ kind: "redirect", to });
    }
    expect((await ticks(tCs)).map((t) => t.subject_id)).toEqual([w.subjectId]);
  });
});

// =====================================================================================================================
describe("2. routing by subject", () => {
  it("every approved teacher of the subject sees the test, oldest first; other subjects and in-progress tests are not shown", async () => {
    const first = await csTest(w.alice);
    const second = await csTest(w.bob);
    const phys = await waitingTest(w.alice, physics, [{ question: q.physics, text: "x" }]);
    await waitingTest(w.bob, physics, [{ question: q.physics }], "in_progress");
    const leftover = await waitingTest(w.bob, w.subjectId, [{ question: w.q.long }], "marking");

    for (const teacher of [tCs, tCs2]) {
      const list = await listTestsToCheck({ id: teacher, role: "teacher" }, { all: true, page: 1 });
      expect(list.rows.map((r) => r.attemptId)).toEqual([first.id, second.id, leftover.id]);
    }
    expect((await listTestsToCheck({ id: tPhysics, role: "teacher" }, { all: false, page: 1 })).rows.map((r) => r.attemptId)).toEqual([phys.id]);
    expect((await listTestsToCheck({ id: tNone, role: "teacher" }, { all: true, page: 1 })).rows).toEqual([]);

    loginAs(tCs);
    const text = await listText({ show: "all" });
    for (const word of ["Alice", "Bob", "Year 12A", "Computer Science", "Binary", "AS", "2026-11-01"]) expect(text).toContain(word);
    expect(text).toContain(`/admin/check/${first.id}`);
    expect(text).not.toContain(`/admin/check/${phys.id}`);
  });

  it("a subject with no approved teacher goes to the Hakimov, who can also see and check everything", async () => {
    const cs = await csTest();
    const lonely = await waitingTest(w.bob, maths, [{ question: q.maths, text: "qed" }]);
    const viewer = { id: admin, role: "admin" as const };
    expect((await listTestsToCheck(viewer, { all: false, page: 1 })).rows.map((r) => r.attemptId)).toEqual([lonely.id]);
    expect((await listTestsToCheck(viewer, { all: true, page: 1 })).rows.map((r) => r.attemptId)).toEqual([cs.id, lonely.id]);
    expect(await getCheckingSummary(admin)).toMatchObject({ waiting: 2, noTeacher: 1, uncovered: [{ subject: "Maths", waiting: 1 }] });

    loginAs(admin);
    expect(await listText()).not.toContain(`/admin/check/${cs.id}`);
    expect(await listText({ show: "all" })).toContain(`/admin/check/${cs.id}`);
    expect((await outcome(() => testPage(cs.id))).kind).toBe("ok");

    // A deactivated teacher no longer counts: their subject falls to the Hakimov.
    await w.db.run("UPDATE users SET teacher_status = 'deactivated' WHERE id = ANY($1::int[])", [[tCs, tCs2]]);
    expect((await listTestsToCheck(viewer, { all: false, page: 1 })).rows.map((r) => r.attemptId)).toEqual([cs.id, lonely.id]);
  });

  it("the list is paginated (50 per page)", async () => {
    for (let i = 0; i < 52; i++) await waitingTest(w.alice, w.subjectId, []);
    const page1 = await listTestsToCheck({ id: tCs, role: "teacher" }, { all: false, page: 1 });
    const page2 = await listTestsToCheck({ id: tCs, role: "teacher" }, { all: false, page: 2 });
    expect([page1.rows.length, page2.rows.length, page1.total, page2.total]).toEqual([50, 2, 52, 52]);
    expect((await listTestsToCheck({ id: tCs, role: "teacher" }, { all: false, page: 9 })).total).toBe(52);
  });

  it("a teacher with no subjects is told to ask the Hakimov (list and dashboard)", async () => {
    await csTest();
    loginAs(tNone);
    expect(await listText()).toContain("Ask the school office to choose your subjects.");
    expect(flattenTree(await value(() => TeacherHome()))).toContain("Ask the school office to choose your subjects.");
  });

  it("the dashboards show the waiting tests and no AI queue, token or worker text", async () => {
    await csTest();
    await waitingTest(w.bob, maths, [{ question: q.maths }]);
    loginAs(tCs);
    const teacher = flattenTree(await value(() => TeacherHome()));
    expect(teacher).toContain("/admin/check");
    expect(teacher).toContain("1 finished test is waiting to be checked.");
    expect(teacher).not.toContain("/admin/review");

    loginAs(admin);
    const hakimov = flattenTree(await value(() => AdminPage()));
    expect(hakimov).toContain("/admin/check");
    expect(hakimov).toContain("Maths: 1 test is waiting and no teacher checks this subject.");
    expect(hakimov).not.toContain("Computer Science: ");
    for (const word of ["AI usage", "Marking worker", "token", "Marking queue", "needing review"]) expect(hakimov).not.toContain(word);
  });

  it("a test finished by a student goes straight to the teacher of its subject", async () => {
    const t = await waitingTest(w.alice, w.subjectId, [{ question: w.q.mcq, text: "2" }, { question: w.q.short }], "in_progress");
    await finishAttempt(t.id, w.alice);
    expect((await listTestsToCheck({ id: tCs, role: "teacher" }, { all: false, page: 1 })).rows.map((r) => r.attemptId)).toEqual([t.id]);
    expect((await answerRows(t.id)).map((a) => a.mark)).toEqual([null, null]); // nothing was marked automatically
  });
});

// =====================================================================================================================
describe("3. who is refused", () => {
  const snapshot = async () => JSON.stringify([
    await w.rows("SELECT id, status, total_mark, checked_by FROM attempts ORDER BY id"),
    await w.rows("SELECT id, mark, feedback, marked_by FROM answers ORDER BY id"),
  ]);

  it("a teacher of another subject (or of none) gets 'not found' on the page and both actions", async () => {
    const t = await csTest();
    const before = await snapshot();
    for (const teacher of [tPhysics, tNone]) {
      loginAs(teacher);
      expect(await outcome(() => testPage(t.id))).toEqual({ kind: "notfound" });
      for (const action of [saveCheckDraftAction, finishCheckAction]) {
        expect(await value(() => action({}, form(marks(t.answerIds, ["1", "1", "1"], t.id))))).toEqual({ error: "That test was not found.", problems: undefined });
      }
      expect(await listText()).not.toContain(`/admin/check/${t.id}`);
    }
    expect(await snapshot()).toBe(before);
  });

  it("pending teachers, students and visitors are sent away from the list, the page and both actions", async () => {
    const t = await csTest();
    await w.db.run("INSERT INTO teacher_subjects (teacher_id, subject_id) VALUES ($1, $2)", [tPending, w.subjectId]); // even with a tick
    const before = await snapshot();
    for (const [who, to] of [[tPending, "/waiting-approval"], [w.alice, "/dashboard"], [null, "/login"]] as const) {
      if (who === null) logout();
      else loginAs(who);
      const redirected = { kind: "redirect", to };
      expect(await outcome(() => listPage())).toEqual(redirected);
      expect(await outcome(() => testPage(t.id))).toEqual(redirected);
      expect(await outcome(() => saveCheckDraftAction({}, form(marks(t.answerIds, ["1", "1", "1"], t.id))))).toEqual(redirected);
      expect(await outcome(() => finishCheckAction({}, form(marks(t.answerIds, ["1", "1", "1"], t.id))))).toEqual(redirected);
    }
    // ...and the data layer itself refuses them, whatever the page in front of it did.
    for (const who of [tPending, w.alice, 987654]) {
      expect(await saveCheck({ viewerId: who, attemptId: t.id, finish: true, entry: () => ({ markText: "1", feedbackText: "" }) })).toMatchObject({ ok: false, reason: "not_found" });
    }
    expect(await snapshot()).toBe(before);
  });

  it("losing the subject counts at once, and made-up or unfinished tests are 'not found'", async () => {
    const t = await csTest();
    const open = await waitingTest(w.bob, w.subjectId, [{ question: w.q.long }], "in_progress");
    loginAs(tCs);
    expect((await outcome(() => testPage(t.id))).kind).toBe("ok");
    for (const id of ["abc", "-1", "0", "99999999999", "987654", open.id]) expect(await outcome(() => testPage(id)), String(id)).toEqual({ kind: "notfound" });
    expect(await value(() => finishCheckAction({}, form(marks(open.answerIds, ["1"], open.id))))).toHaveProperty("error");
    await w.db.run("DELETE FROM teacher_subjects WHERE teacher_id = $1", [tCs]);
    expect(await outcome(() => testPage(t.id))).toEqual({ kind: "notfound" });
    expect(await value(() => finishCheckAction({}, form(marks(t.answerIds, ["1", "1", "1"], t.id))))).toHaveProperty("error", "That test was not found.");
    expect((await attemptRow(t.id)).status).toBe("queued");
    expect((await attemptRow(open.id)).status).toBe("in_progress");
  });

  it("the old review actions cannot be used to mark a waiting test; the attempt page points to the check page", async () => {
    const t = await waitingTest(w.alice, w.subjectId, [{ question: w.q.long, text: "x", mark: 1, markedBy: "ai", flagged: true }]);
    const before = await snapshot();
    for (const teacher of [tPhysics, tCs, admin]) {
      loginAs(teacher);
      const fields = { answer_id: String(t.answerIds[0]), mark: "3", feedback: "sneaky" };
      expect(await value(() => overrideMarkAction({}, form(fields)))).toHaveProperty("error", expect.stringContaining("Tests to check"));
      expect(await value(() => keepAiMarkAction({}, form(fields)))).toHaveProperty("error");
    }
    expect(await snapshot()).toBe(before);

    const attemptPage = async () => flattenTree(await value(() => AttemptReviewPage({ params: Promise.resolve({ id: String(t.id) }) })));
    loginAs(tCs);
    expect(await attemptPage()).toContain(`/admin/check/${t.id}`);
    loginAs(tPhysics);
    const other = await attemptPage();
    expect(other).not.toContain(`/admin/check/${t.id}`);
    expect(other).toContain("waiting to be checked");

    // Once it is done, the review tools work as before (any approved teacher).
    await w.db.run("UPDATE attempts SET status = 'done' WHERE id = $1", [t.id]);
    expect(await value(() => overrideMarkAction({}, form({ answer_id: String(t.answerIds[0]), mark: "3", feedback: "" })))).toHaveProperty("done");
  });
});

// =====================================================================================================================
describe("4. marking a test", () => {
  it("the page shows every answer readably, with the answer key, a hint, and 0 filled in for empty answers", async () => {
    const t = await waitingTest(w.alice, w.subjectId, [
      { question: w.q.long, text: "" },
      { question: w.q.mcq, text: "1" },
      { question: w.q.pic, text: "see picture" },
      { question: q.parts, text: "▶ (a)\n252\n\n▶ (b)\n" },
      { question: q.fill, text: '["pa",""]' },
      { question: q.match, text: "[1,null]" },
    ]);
    loginAs(tCs);
    const html = await testHtml(t.id);
    for (const word of [
      "B. Denary", "252", "(left empty)", "No answer", "accepted:", "Item 1 (Force)", SECRETS.point,
      "The answer key suggests 0 / 1.", "The answer key suggests 1 / 2.", "scheme-image", "Picture for this question",
      "Finish checking and send to student", "Save for later",
    ]) expect(html, word).toContain(word);
    expect(html).not.toContain("▶");
    expect(html).toMatch(new RegExp(`name="mark_${t.answerIds[0]}"[^>]*value="0"`)); // blank: prefilled 0
    expect(html).toMatch(new RegExp(`name="mark_${t.answerIds[1]}"[^>]*value=""`)); // answered: the teacher types it
    expect(suggestMark({ type: "long" } as never)).toBeNull();
  });

  it("only whole numbers from 0 to the question's maximum; one bad value and nothing is saved", async () => {
    const t = await csTest();
    loginAs(tCs);
    for (const bad of ["4", "-1", "2.5", "1e1", "abc"]) {
      for (const action of [saveCheckDraftAction, finishCheckAction]) {
        const state = (await value(() => action({}, form(marks(t.answerIds, [bad, "1", "1"], t.id))))) as CheckState;
        expect(state.problems?.join(" "), bad).toContain("Question 1:");
      }
    }
    expect((await value(() => finishCheckAction({}, form(marks(t.answerIds, ["3", "2", "1"], t.id))))).problems?.join(" ")).toContain("Question 2:");
    const long = form(marks(t.answerIds, ["3", "1", "1"], t.id));
    long.set(`feedback_${t.answerIds[2]}`, "x".repeat(2001));
    expect((await value(() => finishCheckAction({}, long))).problems?.join(" ")).toContain("Question 3: the feedback is too long");
    expect((await answerRows(t.id)).map((a) => a.mark)).toEqual([null, null, null]);
    expect((await attemptRow(t.id)).status).toBe("queued");
  });

  it("save for later keeps what was typed, never changes the status, and the student sees nothing", async () => {
    const t = await csTest();
    loginAs(tCs);
    const fields = form(marks(t.answerIds, ["2", "", "0"], t.id));
    fields.set(`feedback_${t.answerIds[0]}`, "DRAFT-NOTE\r\nsecond line");
    expect(await value(() => saveCheckDraftAction({}, fields))).toHaveProperty("done");
    expect(await attemptRow(t.id)).toMatchObject({ status: "queued", checked_by: null, checked_at: null, total_mark: null });
    expect(await answerRows(t.id)).toMatchObject([
      { mark: 2, feedback: "DRAFT-NOTE\nsecond line", marked_by: "teacher", reviewed_by: null },
      { mark: null, feedback: null, marked_by: null },
      { mark: 0, marked_by: "teacher" },
    ]);
    expect(await testHtml(t.id)).toContain("DRAFT-NOTE");
    expect(JSON.stringify(await getResultsForUser(t.id, w.alice))).not.toContain("DRAFT-NOTE");
  });

  it("a page opened earlier cannot wipe work saved since: 'Save for later' writes only what was changed on that page", async () => {
    const t = await csTest();
    const [a, b, c] = t.answerIds;
    /** The form as the browser sends it: what each box showed at load time (was_) and what it holds now. */
    const page = (typed: Record<number, [string, string]>) => {
      const f = form({ attempt_id: String(t.id) });
      for (const id of t.answerIds) {
        const [mark, feedback] = typed[id] ?? ["", ""];
        f.set(`was_mark_${id}`, "");
        f.set(`was_feedback_${id}`, "");
        f.set(`mark_${id}`, mark);
        f.set(`feedback_${id}`, feedback);
      }
      return f;
    };
    loginAs(tCs);
    await value(() => saveCheckDraftAction({}, page({ [a]: ["2", "from the first teacher"] })));
    loginAs(tCs2); // opened before that save: every box still empty
    await value(() => saveCheckDraftAction({}, page({ [b]: ["1", ""] })));
    expect(await answerRows(t.id)).toMatchObject([{ mark: 2, feedback: "from the first teacher" }, { mark: 1 }, { mark: null }]);
    // finishing writes exactly what is on screen, so the missing ones are asked for
    expect((await value(() => finishCheckAction({}, page({ [c]: ["1", ""] })))).problems).toEqual(["Give a mark to questions 1, 2."]);

    // a box that was cleared on purpose (it showed something) is cleared
    loginAs(tCs);
    const cleared = page({});
    cleared.set(`was_mark_${a}`, "2");
    cleared.set(`was_feedback_${a}`, "from the first teacher");
    await value(() => saveCheckDraftAction({}, cleared));
    expect((await answerRows(t.id))[0]).toMatchObject({ mark: null, feedback: null, marked_by: null });
  });

  it("hostile form values change nothing outside the test and never crash", async () => {
    const t = await csTest(w.alice);
    const other = await waitingTest(w.bob, physics, [{ question: q.physics, text: "x" }]);
    loginAs(tCs);
    const f = form(marks(t.answerIds, ["1", "1", "1"], t.id));
    f.set(`mark_${other.answerIds[0]}`, "2"); // another test's answer
    f.set(`feedback_${other.answerIds[0]}`, "injected");
    f.set(`feedback_${t.answerIds[0]}`, "a\u0000b'); DROP TABLE answers; --");
    f.set(`mark_${t.answerIds[1]}`, new File(["9"], "x.txt"));
    expect(await value(() => saveCheckDraftAction({}, f))).toHaveProperty("done");
    expect((await answerRows(other.id))[0]).toMatchObject({ mark: null, feedback: null });
    expect(await answerRows(t.id)).toMatchObject([{ mark: 1, feedback: "ab'); DROP TABLE answers; --" }, { mark: null }, { mark: 1 }]);
    // another test's id with this teacher's form: not found, nothing written
    f.set("attempt_id", String(other.id));
    expect(await value(() => finishCheckAction({}, f))).toHaveProperty("error", "That test was not found.");
    for (const id of ["", "1 OR 1=1", "-1", "1.5", "9999999999"]) {
      f.set("attempt_id", id);
      expect(await value(() => finishCheckAction({}, f)), id).toHaveProperty("error");
    }
    expect((await attemptRow(other.id)).status).toBe("queued");
  });

  it("a made-up ?sent= or page number in the address does nothing", async () => {
    const t = await csTest();
    loginAs(tCs);
    expect(await listText({ sent: String(t.id) })).not.toContain("the marks were sent");
    for (const page of ["Infinity", "-5", "1e21", "abc", "99999999999"]) expect(await listText({ page }), page).toContain(`/admin/check/${t.id}`);
  });

  it("finishing needs a mark for every answer and says which are missing", async () => {
    const t = await csTest();
    loginAs(tCs);
    const state = await value(() => finishCheckAction({}, form(marks(t.answerIds, ["2", "", undefined as never], t.id))));
    expect(state.error).toContain("Not sent");
    expect(state.problems).toEqual(["Give a mark to questions 2, 3."]);
    expect((await answerRows(t.id)).map((a) => a.mark)).toEqual([null, null, null]);
    expect((await attemptRow(t.id)).status).toBe("queued");
  });

  it("finish: done, total added up, who checked is recorded, and a changed automatic mark is kept", async () => {
    const t = await waitingTest(w.alice, w.subjectId, [
      { question: w.q.long, text: "x", mark: 1, markedBy: "ai", feedback: "AI words", flagged: true },
      { question: w.q.short, text: "8", mark: 1, markedBy: "code" },
      { question: w.q.mcq, text: "1" },
    ]);
    loginAs(tCs);
    const fields = form(marks(t.answerIds, ["3", "1", "0"], t.id));
    fields.set(`feedback_${t.answerIds[0]}`, "Well explained");
    expect(await outcome(() => finishCheckAction({}, fields))).toEqual({ kind: "redirect", to: `/admin/check?sent=${t.id}` });

    expect(await attemptRow(t.id)).toMatchObject({ status: "done", total_mark: 4, max_total: 5, checked_by: tCs });
    expect((await attemptRow(t.id)).checked_at).toBeTruthy();
    expect((await attemptRow(t.id)).done_at).toBeTruthy();
    expect(await answerRows(t.id)).toEqual([
      { mark: 3, feedback: "Well explained", marked_by: "teacher", needs_review: false, original_mark: 1, original_feedback: "AI words", original_marked_by: "ai", overridden_by: tCs, reviewed_by: tCs },
      { mark: 1, feedback: null, marked_by: "teacher", needs_review: false, original_mark: null, original_feedback: null, original_marked_by: null, overridden_by: null, reviewed_by: tCs },
      { mark: 0, feedback: null, marked_by: "teacher", needs_review: false, original_mark: null, original_feedback: null, original_marked_by: null, overridden_by: null, reviewed_by: tCs },
    ]);
    expect((await listTestsToCheck({ id: tCs, role: "teacher" }, { all: false, page: 1 })).rows).toEqual([]);
    expect(await listText({ sent: String(t.id) })).toContain("the marks were sent to the student");
    const results = await getResultsForUser(t.id, w.alice);
    expect(results?.attempt).toMatchObject({ status: "done", totalMark: 4 });
  });

  it("whoever finishes first marks it: the second teacher changes nothing", async () => {
    const t = await csTest();
    loginAs(tCs);
    await outcome(() => finishCheckAction({}, form(marks(t.answerIds, ["3", "1", "1"], t.id))));
    const before = JSON.stringify([await attemptRow(t.id), await answerRows(t.id)]);

    loginAs(tCs2);
    for (const action of [finishCheckAction, saveCheckDraftAction]) {
      expect(await value(() => action({}, form(marks(t.answerIds, ["0", "0", "0"], t.id))))).toHaveProperty(
        "error", "This test has already been checked by someone else. Nothing was changed.",
      );
    }
    const page = flattenTree(await value(() => testPage(t.id)));
    expect(page).toContain("Already checked");
    expect(page).toContain("bobur.cs");
    expect(JSON.stringify([await attemptRow(t.id), await answerRows(t.id)])).toBe(before);
    loginAs(tPhysics);
    expect(await outcome(() => testPage(t.id))).toEqual({ kind: "notfound" });
  });

  it("two teachers finishing at the same moment: exactly one wins", async () => {
    const t = await csTest();
    const finish = (viewerId: number, mark: string) => saveCheck({ viewerId, attemptId: t.id, finish: true, entry: () => ({ markText: mark, feedbackText: "" }) });
    const [a, b] = await Promise.all([finish(tCs, "1"), finish(tCs2, "0")]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const winner = a.ok ? { id: tCs, total: 3 } : { id: tCs2, total: 0 };
    expect(await attemptRow(t.id)).toMatchObject({ status: "done", checked_by: winner.id, total_mark: winner.total });
  });

  it("with automatic marking switched on, the check page and actions mark nothing", async () => {
    const t = await csTest();
    process.env.MARKING_MODE = "auto";
    loginAs(tCs);
    expect(await outcome(() => testPage(t.id))).toEqual({ kind: "notfound" });
    expect(await value(() => finishCheckAction({}, form(marks(t.answerIds, ["1", "1", "1"], t.id))))).toHaveProperty("error");
    expect((await attemptRow(t.id)).status).toBe("queued");
  });
});
