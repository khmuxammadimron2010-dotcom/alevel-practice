// Question ownership and the Main Admin's "Assign questions" tool. REAL guards (lib/auth.ts), REAL actions and pages, real signed
// session cookies, on a throw-away in-memory Postgres (nothing real, no Anthropic, no Google).
//  1. only the Main Admin can assign (everyone else is turned away and nothing changes)
//  2. only to APPROVED teachers (waiting, rejected, deactivated, students, the admin and made-up ids are refused)
//  3. each scope changes exactly the expected questions; the number is shown first and confirmed; the real number is reported
//  4. ownership changes nothing students see, and no mark, attempt or result
//  5. new questions and imports record the uploader; a teacher edits only their own questions and cannot reassign ownership
import fs from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { flattenTree, loginAs, outcome, resetRequest, seedWorld, type World } from "./security/env";
import { assignQuestionsAction } from "@/app/actions/question-owners";
import { createQuestionAction, updateQuestionAction, uploadQuestionsAction } from "@/app/actions/questions";
import { getResultsForUser, getTestForUser, listMyAttempts } from "@/lib/student/attempts";
import { listSubjectCards } from "@/lib/student/catalog";
import { importTopicalPack } from "@/lib/admin/topical-import";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const text = (node: unknown) => flattenTree(node);

let w: World;
let admin: number, tA: number, tB: number, tPending: number, tRejected: number, tDeactivated: number;
let phys: number, physMotion: number, physWaves: number; // a second subject with two topics, for the scope tests
const q: Record<string, number> = {};

const form = (fields: Record<string, string | File>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const props = (id: string) => ({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });

async function makeTeacher(email: string, status: "pending" | "approved" | "rejected" | "deactivated") {
  return (await w.rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ($1, $2, 'x', 'teacher', $3) RETURNING id", [email, email.split("@")[0], status]))[0].id as number;
}
async function addQuestion(key: string, topicId: number, level: "AS" | "A2", ownerId: number | null, type = "long") {
  q[key] = (await w.rows("INSERT INTO questions (topic_id, level, type, text, max_marks, owner_id) VALUES ($1, $2, $3, $4, 2, $5) RETURNING id", [topicId, level, type, `Question ${key} text`, ownerId]))[0].id as number;
  await w.rows("INSERT INTO mark_schemes (question_id, points) VALUES ($1, $2::jsonb)", [q[key], JSON.stringify([`SCHEMEPOINT-${key}`])]);
}
const ownerOf = async (id: number) => (await w.rows("SELECT owner_id FROM questions WHERE id = $1", [id]))[0].owner_id as number | null;
const owners = async () => Object.fromEntries(await Promise.all(Object.entries(q).map(async ([k, id]) => [k, await ownerOf(id)])));
const resetOwners = async (map: Record<string, number | null>) => { for (const [k, owner] of Object.entries(map)) await w.rows("UPDATE questions SET owner_id = $2 WHERE id = $1", [q[k], owner]); };
const assign = (fields: Record<string, string>) => outcome(() => assignQuestionsAction({}, form(fields)));
type AssignResult = { error?: string; done?: string; preview?: { count: number; teacher: string } };
const valueOf = (r: Awaited<ReturnType<typeof assign>>): AssignResult => (r.kind === "ok" ? (r.value as AssignResult) : { error: `NOT RUN: ${JSON.stringify(r)}` });
/** Is the AssignBox component anywhere in this rendered page (a React element tree)? */
function hasAssignBox(node: unknown, seen = new Set<unknown>()): boolean {
  if (!node || typeof node !== "object" || seen.has(node)) return false;
  seen.add(node);
  const element = node as { type?: unknown; props?: { children?: unknown } };
  if (typeof element.type === "function" && element.type.name === "AssignBox") return true;
  if (Array.isArray(node)) return node.some((n) => hasAssignBox(n, seen));
  const children = element.props?.children;
  return hasAssignBox(children, seen) || (typeof element.type === "function" && false);
}

// The layout of questions used by the scope tests (owner letters: A = teacher A, B = teacher B, M = Main Admin, - = nobody)
//   physics / Motion / AS : p1 (-)  p2 (A)  p3 (-)         physics / Motion / A2 : p4 (B)
//   physics / Waves  / AS : p5 (-)  p6 (M)                 seed (Computer Science / Binary / AS): long, short, mcq, pic  (all -)
const START = () => ({ p1: null, p2: tA, p3: null, p4: tB, p5: null, p6: admin });

beforeAll(async () => {
  w = await seedWorld();
  admin = w.adminId;
  tA = await makeTeacher("terry.a@owners.test", "approved");
  tB = await makeTeacher("tilly.b@owners.test", "approved");
  tPending = await makeTeacher("pat.pending@owners.test", "pending");
  tRejected = await makeTeacher("rae.rejected@owners.test", "rejected");
  tDeactivated = await makeTeacher("dee.deactivated@owners.test", "deactivated");
  phys = (await w.rows("INSERT INTO subjects (name) VALUES ('Physics') RETURNING id"))[0].id as number;
  physMotion = (await w.rows("INSERT INTO topics (subject_id, name) VALUES ($1, 'Motion') RETURNING id", [phys]))[0].id as number;
  physWaves = (await w.rows("INSERT INTO topics (subject_id, name) VALUES ($1, 'Waves') RETURNING id", [phys]))[0].id as number;
  await addQuestion("p1", physMotion, "AS", null);
  await addQuestion("p2", physMotion, "AS", tA);
  await addQuestion("p3", physMotion, "AS", null);
  await addQuestion("p4", physMotion, "A2", tB);
  await addQuestion("p5", physWaves, "AS", null);
  await addQuestion("p6", physWaves, "AS", admin);
  for (const [key, id] of Object.entries(w.q)) q[`seed_${key}`] = id;
}, 60_000);
const SPEC: Record<string, [string, string]> = { p1: ["Motion", "AS"], p2: ["Motion", "AS"], p3: ["Motion", "AS"], p4: ["Motion", "A2"], p5: ["Waves", "AS"], p6: ["Waves", "AS"] };
beforeEach(async () => {
  resetRequest();
  // put every Physics question back exactly as it was created (earlier tests edit some of them)
  for (const [key, [topic, level]] of Object.entries(SPEC)) {
    await w.rows("UPDATE questions SET text = $2, level = $3, max_marks = 2, topic_id = $4 WHERE id = $1", [q[key], `Question ${key} text`, level, topic === "Motion" ? physMotion : physWaves]);
  }
  await resetOwners(START());
  for (const key of Object.keys(q).filter((k) => k.startsWith("seed_"))) await w.rows("UPDATE questions SET owner_id = NULL WHERE id = $1", [q[key]]);
});

// =====================================================================================================================
describe("1. only the Main Admin can assign", () => {
  const fields = () => ({ teacher_id: String(tB), scope: "all", step: "apply", expected: "99" });

  it("a logged-out visitor, a student and every kind of teacher are turned away; nothing changes", async () => {
    const before = await owners();
    const cases: [string, () => void, string][] = [
      ["logged out", () => resetRequest(), "/login"],
      ["a student", () => loginAs(w.alice), "/dashboard"],
      ["an APPROVED teacher", () => loginAs(tA), "/admin"],
      ["a waiting teacher", () => loginAs(tPending), "/waiting-approval"],
      ["a rejected teacher", () => loginAs(tRejected), "/waiting-approval"],
      ["a deactivated teacher", () => loginAs(tDeactivated), "/waiting-approval"],
    ];
    for (const [label, login, to] of cases) {
      resetRequest();
      login();
      expect(await assign(fields()), label).toEqual({ kind: "redirect", to });
    }
    expect(await owners()).toEqual(before);
  });

  it("the action calls requireAdmin as its very first await (so nothing is read from a form before the check)", () => {
    const src = read("app/actions/question-owners.ts");
    expect(src).toMatch(/export async function assignQuestionsAction\([^)]*\)[^{]*\{\s*await requireAdmin\(\);/);
    expect(src).not.toMatch(/requireStaff/);
  });

  it("the Main Admin gets the assign box on /admin/questions, a teacher does not", async () => {
    const { default: Questions } = await import("@/app/admin/questions/page");
    const render = async () => ((await outcome(() => Questions({ searchParams: Promise.resolve({}) }))) as { value: unknown }).value;
    loginAs(admin);
    expect(hasAssignBox(await render())).toBe(true);
    loginAs(tA);
    expect(hasAssignBox(await render())).toBe(false);
  });
});

// =====================================================================================================================
describe("2. only to APPROVED teachers", () => {
  it("waiting, rejected and deactivated teachers, students, the Main Admin and made-up ids are refused, and nothing changes", async () => {
    loginAs(admin);
    const before = await owners();
    for (const [label, id] of [["waiting", tPending], ["rejected", tRejected], ["deactivated", tDeactivated], ["a student", w.alice], ["the Main Admin", admin], ["a made-up id", 987654], ["no id", NaN]] as const) {
      for (const step of ["preview", "apply"]) {
        const r = valueOf(await assign({ teacher_id: String(id), scope: "all", step, expected: "3" }));
        expect(r.error, `${label} (${step})`).toMatch(/approved teacher/);
      }
    }
    expect(await owners()).toEqual(before);
  });

  it("an approved teacher is accepted", async () => {
    loginAs(admin);
    expect(valueOf(await assign({ teacher_id: String(tA), scope: "unowned", step: "preview" })).preview?.teacher).toBe("terry.a");
  });

  it("the dropdown offers only approved teachers", async () => {
    const { listAssignableTeachers } = await import("@/lib/admin/question-owners");
    expect((await listAssignableTeachers()).map((t) => t.id).sort()).toEqual([tA, tB].sort());
  });
});

// =====================================================================================================================
describe("3. each scope changes exactly the expected questions", () => {
  beforeEach(() => loginAs(admin));

  /** Preview, then confirm with the number shown, like the screen does. */
  async function twoSteps(fields: Record<string, string>) {
    const preview = valueOf(await assign({ ...fields, step: "preview" }));
    const applied = valueOf(await assign({ ...fields, step: "apply", expected: String(preview.preview?.count ?? -1), expected_teacher: fields.teacher_id, expected_scope: fields.scope }));
    return { preview, applied };
  }

  it("'only questions with no owner' gives A exactly the questions nobody owned (B's and the Main Admin's stay)", async () => {
    const { preview, applied } = await twoSteps({ teacher_id: String(tA), scope: "unowned" });
    expect(preview.preview?.count).toBe(3 + 4); // p1, p3, p5 + the four seeded questions
    expect(applied.done).toBe("Done. 7 questions now belong to terry.a.");
    expect(await owners()).toMatchObject({ p1: tA, p2: tA, p3: tA, p4: tB, p5: tA, p6: admin, seed_long: tA, seed_short: tA, seed_mcq: tA, seed_pic: tA });
  });

  it("'all questions' gives A every question A does not already own (and says how many really changed)", async () => {
    const { preview, applied } = await twoSteps({ teacher_id: String(tA), scope: "all" });
    expect(preview.preview?.count).toBe(9); // 10 questions in all, one (p2) is already A's
    expect(applied.done).toBe("Done. 9 questions now belong to terry.a.");
    expect(Object.values(await owners()).every((o) => o === tA)).toBe(true);
  });

  it("'the current filtered list' changes exactly what the filters match (subject / topic / level), including questions owned by others", async () => {
    // subject = Physics, topic = Motion, level = AS  ->  p1 (-), p2 (A), p3 (-)
    const one = await twoSteps({ teacher_id: String(tB), scope: "filtered", f_subject: String(phys), f_topic: String(physMotion), f_level: "AS" });
    expect(one.preview.preview?.count).toBe(3);
    expect(one.applied.done).toBe("Done. 3 questions now belong to tilly.b.");
    expect(await owners()).toMatchObject({ p1: tB, p2: tB, p3: tB, p4: tB, p5: null, p6: admin });
    await resetOwners(START());

    // subject only (all of Physics): six questions, one (p4) already B's, so five change
    const physicsOnly = await twoSteps({ teacher_id: String(tB), scope: "filtered", f_subject: String(phys) });
    expect(physicsOnly.preview.preview?.count).toBe(5);
    expect(await owners()).toMatchObject({ p1: tB, p2: tB, p3: tB, p4: tB, p5: tB, p6: tB, seed_long: null });
    await resetOwners(START());

    // level A2 only, in every subject: just p4
    expect((await twoSteps({ teacher_id: String(tA), scope: "filtered", f_level: "A2" })).applied.done).toBe("Done. 1 question now belongs to terry.a.");
    expect(await owners()).toMatchObject({ p1: null, p2: tA, p4: tA, p6: admin });
    await resetOwners(START());

    // the owner filter and the search are part of "the current filtered list" too
    const noOwnerInWaves = await twoSteps({ teacher_id: String(tA), scope: "filtered", f_topic: String(physWaves), f_owner: "none" });
    expect(noOwnerInWaves.preview.preview?.count).toBe(1); // p5 only (p6 belongs to the Main Admin)
    expect(await owners()).toMatchObject({ p5: tA, p6: admin });
    await resetOwners(START());
    expect((await twoSteps({ teacher_id: String(tA), scope: "filtered", f_q: "Question p4" })).applied.done).toBe("Done. 1 question now belongs to terry.a.");
    await resetOwners(START());
    expect((await twoSteps({ teacher_id: String(tA), scope: "filtered", f_owner: String(tB) })).applied.done).toBe("Done. 1 question now belongs to terry.a."); // B's only question
  });

  it("filters that match nothing change nothing, and the answer says so", async () => {
    expect(valueOf(await assign({ teacher_id: String(tA), scope: "filtered", f_q: "no question says this", step: "preview" })).error).toMatch(/Nothing to change/);
    expect(valueOf(await assign({ teacher_id: String(tA), scope: "filtered", f_q: "no question says this", step: "apply", expected: "0" })).error).toMatch(/Nothing to change/);
  });

  it("the preview changes nothing; the apply step refuses a number that is not the real number", async () => {
    const before = await owners();
    expect(valueOf(await assign({ teacher_id: String(tA), scope: "all", step: "preview" })).preview?.count).toBe(9);
    expect(await owners()).toEqual(before);
    for (const expected of ["3", "0", "-1", "abc", "", "10"]) {
      expect(valueOf(await assign({ teacher_id: String(tA), scope: "all", step: "apply", expected, expected_teacher: String(tA), expected_scope: "all" })).error, expected).toMatch(/changed while you were deciding/);
    }
    // the preview was for ANOTHER teacher or ANOTHER scope than the one being applied: refused, even if the number matches
    for (const [teacher, scope] of [[tB, "all"], [tA, "unowned"], [NaN, "all"], [tA, ""]] as const) {
      expect(valueOf(await assign({ teacher_id: String(tA), scope: "all", step: "apply", expected: "9", expected_teacher: String(teacher), expected_scope: scope })).error, `${teacher}/${scope}`).toMatch(/changed the teacher or the questions/);
    }
    // and a confirmation with no teacher/scope at all (a hand-made request) is refused too
    expect(valueOf(await assign({ teacher_id: String(tA), scope: "all", step: "apply", expected: "9" })).error).toMatch(/changed the teacher or the questions/);
    expect(await owners()).toEqual(before);
    // no 'step' at all is only a preview (never a change)
    expect(valueOf(await assign({ teacher_id: String(tA), scope: "all", expected: "9" })).preview?.count).toBe(9);
    expect(await owners()).toEqual(before);
  });

  it("a made-up scope or tampered filters are refused or ignored (and filters are never pasted into SQL)", async () => {
    const before = await owners();
    expect(valueOf(await assign({ teacher_id: String(tA), scope: "everything", step: "apply", expected: "9" })).error).toMatch(/choose which questions/i);
    const r = valueOf(await assign({ teacher_id: String(tA), scope: "filtered", f_subject: "1 OR 1=1", f_topic: "-5", f_level: "AS'; DROP TABLE questions;--", f_type: "x", f_owner: "1; DELETE", step: "preview" }));
    expect(r.preview?.count).toBe(9); // the junk filters were ignored (= no filter), nothing was executed
    expect(await owners()).toEqual(before);
    expect((await w.rows("SELECT count(*)::int AS n FROM questions"))[0].n).toBe(10);
  });
});

// =====================================================================================================================
describe("4. ownership changes nothing students see, and no mark, attempt or result", () => {
  it("student pages, tests and results are identical before and after an assignment; only questions.owner_id changes", async () => {
    // a student with a finished, marked attempt
    const attemptId = (await w.rows("INSERT INTO attempts (user_id, subject_id, topic_id, level, status, total_mark, max_total, done_at) VALUES ($1, $2, $3, 'AS', 'done', 2, 3, now()) RETURNING id", [w.alice, w.subjectId, w.topicId]))[0].id as number;
    await w.rows("INSERT INTO answers (attempt_id, question_id, answer_text, mark, feedback, marked_by) VALUES ($1, $2, 'my answer', 2, 'Good', 'ai')", [attemptId, w.q.long]);
    const snapshot = async () => JSON.stringify({
      cards: await listSubjectCards(),
      test: await getTestForUser(attemptId, w.alice),
      results: await getResultsForUser(attemptId, w.alice),
      attempts: await listMyAttempts(w.alice),
      marks: await w.rows("SELECT id, mark, feedback, marked_by, needs_review FROM answers ORDER BY id"),
      attemptRows: await w.rows("SELECT id, status, total_mark, max_total FROM attempts ORDER BY id"),
      questions: await w.rows("SELECT id, topic_id, level, type, text, options, max_marks, image_url, updated_at FROM questions ORDER BY id"),
      schemes: await w.rows("SELECT question_id, points, correct_option, accepted_answers FROM mark_schemes ORDER BY question_id"),
    });
    const before = await snapshot();
    loginAs(admin);
    const applied = valueOf(await assign({ teacher_id: String(tA), scope: "all", step: "apply", expected: "9", expected_teacher: String(tA), expected_scope: "all" }));
    expect(applied.done).toMatch(/^Done\. 9 questions/);
    expect(await snapshot()).toBe(before); // not one student-visible byte, mark, attempt or timestamp moved
    expect(Object.values(await owners()).every((o) => o === tA)).toBe(true);
    expect(JSON.stringify(await getTestForUser(attemptId, w.alice))).not.toMatch(/owner/i);
    expect(JSON.stringify(await getResultsForUser(attemptId, w.alice))).not.toMatch(/owner/i);
  });

  it("no student-side code reads the owner column (so ownership can never reach a student)", () => {
    const studentSide = [...fs.readdirSync(path.join(ROOT, "lib/student")).map((f) => `lib/student/${f}`), "app/dashboard/page.tsx", "app/history/page.tsx", "app/subjects/[id]/page.tsx", "app/test/[attemptId]/page.tsx", "app/test/[attemptId]/results/page.tsx", "app/api/attempts/[id]/status/route.ts"];
    for (const f of studentSide) expect(read(f), f).not.toMatch(/owner_id|ownerId|ownerName/);
    // the assign tool writes ONLY owner_id: it never touches marks, attempts, answers, schemes or timestamps
    const lib = read("lib/admin/question-owners.ts").replace(/\/\/[^\n]*/g, ""); // code only, without comments
    expect(lib).not.toMatch(/\bUPDATE\s+(answers|attempts|mark_schemes)\b|updated_at/);
    expect(lib.match(/UPDATE questions q SET owner_id = /g)?.length).toBe(1);
  });
});

// =====================================================================================================================
describe("5. who owns what: new questions, imports, and the teacher edit rule", () => {
  const csv = (rows: string[]) => new File([["topic,level,type,question,max_marks,marking_scheme", ...rows].join("\n")], "q.csv", { type: "text/csv" });
  const upload = (file: File, subjectId = phys) => outcome(() => uploadQuestionsAction({}, form({ subject_id: String(subjectId), file })));
  const ownerByText = async (t: string) => (await w.rows("SELECT owner_id FROM questions WHERE text = $1", [t]))[0]?.owner_id as number | null | undefined;
  const updateForm = (id: number, extra: Record<string, string> = {}) => form({ id: String(id), subject_id: String(phys), topic: "Motion", level: "AS", type: "long", question: "Edited wording", max_marks: "2", marking_scheme: "one point", ...extra });

  it("a question added by a teacher is owned by that teacher; one added by the Main Admin is owned by the Main Admin", async () => {
    loginAs(tA);
    await outcome(() => createQuestionAction({}, form({ subject_id: String(phys), topic: "Motion", level: "AS", type: "long", question: "Added by teacher A", max_marks: "2", marking_scheme: "a point" })));
    expect(await ownerByText("Added by teacher A")).toBe(tA);
    loginAs(admin);
    await outcome(() => createQuestionAction({}, form({ subject_id: String(phys), topic: "Motion", level: "AS", type: "long", question: "Added by the admin", max_marks: "2", marking_scheme: "a point" })));
    expect(await ownerByText("Added by the admin")).toBe(admin);
  });

  it("a CSV upload records the uploader for new questions; updating your OWN question keeps you as owner", async () => {
    loginAs(tB);
    const r = await upload(csv(["Motion,AS,long,CSV question one,2,point a", "Motion,AS,long,CSV question two,2,point b"]));
    expect(r.kind === "ok" && (r.value as { summary?: { created: number } }).summary?.created).toBe(2);
    expect(await ownerByText("CSV question one")).toBe(tB);
    expect(await ownerByText("CSV question two")).toBe(tB);
    const again = await upload(csv(["Motion,AS,long,CSV question one,3,changed scheme"]));
    expect(again.kind === "ok" && (again.value as { summary?: { updated: number } }).summary?.updated).toBe(1);
    expect(await ownerByText("CSV question one")).toBe(tB);
  });

  it("a teacher's CSV that would change someone else's (or an unowned) question is refused as a whole, naming the row", async () => {
    loginAs(tA);
    const snapshot = async () => JSON.stringify(await w.rows("SELECT id, text, max_marks, owner_id FROM questions ORDER BY id"));
    const before = await snapshot();
    // row 2 is new, row 3 matches p4 (owned by B): nothing at all is saved
    const r = await upload(csv(["Motion,AS,long,A brand new question,2,x", "Motion,A2,long,Question p4 text,2,x"]));
    const out = r.kind === "ok" ? (r.value as { errors?: { row: number; message: string }[] }) : {};
    expect(out.errors?.[0]).toMatchObject({ row: 3, message: expect.stringMatching(/belongs to someone else/) });
    expect(await snapshot()).toBe(before); // even the new row 2 was not saved
    // an UNOWNED question is not theirs either
    const unowned = await upload(csv(["Motion,AS,long,Question p1 text,2,x"]));
    expect(unowned.kind === "ok" && (unowned.value as { errors?: { row: number }[] }).errors?.[0].row).toBe(2);
    expect(await snapshot()).toBe(before);
  });

  it("the Main Admin's CSV can update any question and does NOT take it over (the owner stays)", async () => {
    loginAs(admin);
    const r = await upload(csv(["Motion,A2,long,Question p4 text,5,admin changed the scheme"]));
    expect(r.kind === "ok" && (r.value as { summary?: { updated: number } }).summary?.updated).toBe(1);
    expect(await ownerOf(q.p4)).toBe(tB);
    expect((await w.rows("SELECT max_marks FROM questions WHERE id = $1", [q.p4]))[0].max_marks).toBe(5);
  });

  it("the topical-pack importer records the importing Main Admin for NEW questions and leaves existing owners alone", async () => {
    const png = fs.readFileSync(path.join(ROOT, "design/dis-logo.png"));
    const item = (t: string) => ({ topic: "Pack topic", text: t, maxMarks: 2, image: png, imageVersion: "v1", schemeImage: png }) as never;
    await importTopicalPack(phys, "AS", [item("Pack question one")], admin);
    expect(await ownerByText("Pack question one")).toBe(admin);
    await w.rows("UPDATE questions SET owner_id = $2 WHERE text = $1", ["Pack question one", tA]);
    await importTopicalPack(phys, "AS", [item("Pack question one")], admin); // re-import = update
    expect(await ownerByText("Pack question one")).toBe(tA);
  });

  it("a teacher can edit only their OWN questions: not another teacher's, not an unowned one, not the Main Admin's", async () => {
    const { default: EditPage } = await import("@/app/admin/questions/[id]/edit/page");
    loginAs(tA);
    const open = (id: number) => outcome(() => EditPage(props(String(id))));
    expect((await open(q.p2)).kind).toBe("ok");
    for (const other of [q.p4, q.p1, q.p6, q.seed_long]) expect(await open(other), `question ${other}`).toEqual({ kind: "notfound" });

    const snapshot = async () => JSON.stringify(await w.rows("SELECT id, text, max_marks, topic_id, owner_id FROM questions ORDER BY id"));
    const before = await snapshot();
    for (const other of [q.p4, q.p1, q.p6]) {
      const r = await outcome(() => updateQuestionAction({}, updateForm(other)));
      expect(r.kind === "ok" && (r.value as { error?: string }).error, `question ${other}`).toBe("You can only edit your own questions.");
    }
    expect(await snapshot()).toBe(before);

    // their own can be edited (the action redirects to the list on success)
    expect(await outcome(() => updateQuestionAction({}, updateForm(q.p2)))).toEqual({ kind: "redirect", to: "/admin/questions" });
    expect((await w.rows("SELECT text FROM questions WHERE id = $1", [q.p2]))[0].text).toBe("Edited wording");
  });

  it("a teacher cannot reassign ownership: sending owner fields changes nothing, and nothing in the edit path writes owner_id", async () => {
    loginAs(tA);
    const r = await outcome(() => updateQuestionAction({}, updateForm(q.p2, { owner_id: String(tB), ownerId: String(tB), owner: String(tB) })));
    expect(r).toEqual({ kind: "redirect", to: "/admin/questions" });
    expect(await ownerOf(q.p2)).toBe(tA);
    expect(read("app/admin/questions/QuestionForm.tsx")).not.toMatch(/owner/i);
    expect(read("app/actions/questions.ts")).not.toMatch(/owner_id/);
    const sql = read("lib/admin/questions.ts");
    expect(sql.match(/UPDATE questions\s+SET[\s\S]*?WHERE/)?.[0]).not.toMatch(/owner_id/); // the edit never sets owner_id
    expect(sql.match(/DO UPDATE\s+SET type = EXCLUDED\.type[\s\S]*?updated_at = now\(\)/)?.[0]).toBeTruthy();
    expect(sql.match(/DO UPDATE\s+SET type = EXCLUDED\.type[\s\S]*?updated_at = now\(\)/)?.[0]).not.toMatch(/owner_id/); // neither does the CSV re-upload
  });

  it("the Main Admin can edit any question, and the owner is not changed by an edit", async () => {
    loginAs(admin);
    const { default: EditPage } = await import("@/app/admin/questions/[id]/edit/page");
    expect((await outcome(() => EditPage(props(String(q.p4))))).kind).toBe("ok");
    expect(await outcome(() => updateQuestionAction({}, updateForm(q.p4, { level: "A2" })))).toEqual({ kind: "redirect", to: "/admin/questions" });
    expect(await ownerOf(q.p4)).toBe(tB);
  });

  it("the question list shows an Owner label; teachers see 'View only' for questions they do not own; the owner filter has 'no owner'", async () => {
    const { default: Questions } = await import("@/app/admin/questions/page");
    const list = async (params: Record<string, string> = {}) => text(((await outcome(() => Questions({ searchParams: Promise.resolve(params) }))) as { value: unknown }).value);
    loginAs(tA);
    const asTeacher = await list({ subject: String(phys) });
    for (const must of ["Owner", "terry.a", "tilly.b", "No owner", "View only"]) expect(asTeacher, must).toContain(must);
    expect(await list({ owner: "none", subject: String(phys) })).toContain("Question p1 text");
    expect(await list({ owner: "none", subject: String(phys) })).not.toContain("Question p2 text"); // p2 is A's
    loginAs(admin);
    const asAdmin = await list({ owner: String(tB) });
    expect(asAdmin).toContain("Question p4 text");
    expect(asAdmin).not.toContain("Question p1 text");
  });
});
