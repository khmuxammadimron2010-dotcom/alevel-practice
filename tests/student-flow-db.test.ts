// The student flow, tested against an in-memory Postgres (tests/helpers/pglite.ts).
// The real Neon database is never touched. The AI is not involved anywhere in phase 3.
//
// The server actions and the status route run for real; only "who is logged in" is faked.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { testAdmin } from "./helpers/test-admin";

const auth = vi.hoisted(() => ({ user: null as null | { id: number; role: "student" | "admin" } }));

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("@/lib/auth", () => ({
  getCurrentUser: async () => auth.user,
  getActiveUser: async () => auth.user,
  requireStudent: async () => {
    if (!auth.user) throw new Error("REDIRECT:/login");
    if (auth.user.role !== "student") throw new Error("REDIRECT:/admin");
    return auth.user;
  },
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { memoryDb } from "./helpers/pglite";
import { finishAttemptAction, saveAnswerAction, startTestAction } from "@/app/actions/attempts";
import { GET as statusRoute } from "@/app/api/attempts/[id]/status/route";
import { createSubject } from "@/lib/admin/subjects";
import { importQuestions } from "@/lib/admin/questions";
import { parseQuestionCsv } from "@/lib/admin/question-validation";
import { finishAttempt } from "@/lib/marking/finish";
import { getSubjectWithTopics, listSubjectCards } from "@/lib/student/catalog";
import {
  getAttemptStatus,
  getResultsForUser,
  getTestForUser,
  listMyAttempts,
  saveAnswer,
  startOrResumeAttempt,
} from "@/lib/student/attempts";
import { getMyProgress } from "@/lib/student/progress";

// Scheme wording that must NEVER reach a student: the test hunts for these markers.
const POINT = "SECRET-POINT-7f3a";
const ANSWER = "SECRETANSWER-7f3a";

const CSV = [
  "topic,level,type,question,max_marks,marking_scheme,options,correct_answer",
  `Motion,AS,long,Define velocity.,3,"${POINT} rate of change of displacement\n${POINT} it is a vector",,`,
  `Motion,AS,short,State the SI unit of force.,1,,,"newton\n${ANSWER}"`,
  'Motion,AS,mcq,Which quantity is a scalar?,1,,"Velocity\nDisplacement\nSpeed\nAcceleration",C',
  'Motion,AS,mcq,Which quantity is a vector?,2,,"Mass\nTime\nForce\nEnergy",Force',
  `Motion,A2,long,State Newton's first law.,2,"${POINT} stays at rest unless a force acts",,`,
  'Forces,AS,mcq,What is the SI unit of pressure?,1,,"Pascal\nNewton\nJoule\nWatt",A',
  'Forces,AS,short,What is the SI unit of energy?,1,,,"joule\nJ"',
].join("\n");

let db: Awaited<ReturnType<typeof memoryDb>>;
let classId: number;
let motionId: number;
let forcesId: number;
let studentCount = 0;

const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;
const questionId = async (text: string) => (await rows("SELECT id FROM questions WHERE text = $1", [text]))[0].id as number;
const asStudent = (id: number) => void (auth.user = { id, role: "student" });

async function newStudent(): Promise<number> {
  studentCount++;
  const r = await rows(
    "INSERT INTO users (email, name, password_hash, role, class_id) VALUES ($1, $2, 'x', 'student', $3) RETURNING id",
    [`s${studentCount}@example.com`, `Student ${studentCount}`, classId],
  );
  return r[0].id as number;
}

/** Save several answers by question wording. */
async function answer(studentId: number, attemptId: number, byQuestion: Record<string, string>) {
  for (const [text, value] of Object.entries(byQuestion)) {
    expect(await saveAnswer(studentId, attemptId, await questionId(text), value)).toBe("saved");
  }
}

/** Every key name anywhere inside a value (to prove no "correct"/"scheme" field is ever sent). */
function allKeys(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => allKeys(v, found));
  else if (value && typeof value === "object" && !(value instanceof Date)) {
    for (const [k, v] of Object.entries(value)) {
      found.add(k);
      allKeys(v, found);
    }
  }
  return found;
}

beforeAll(async () => {
  db = await memoryDb();
  classId = (await rows("INSERT INTO classes (name) VALUES ('Year 12A') RETURNING id"))[0].id as number;
  await createSubject("Physics");
  const physicsId = (await rows("SELECT id FROM subjects WHERE name = 'Physics'"))[0].id as number;
  const parsed = parseQuestionCsv(CSV, "Physics");
  expect(parsed.errors).toEqual([]);
  await importQuestions(physicsId, parsed.questions, await testAdmin());
  motionId = (await rows("SELECT id FROM topics WHERE name = 'Motion'"))[0].id as number;
  forcesId = (await rows("SELECT id FROM topics WHERE name = 'Forces'"))[0].id as number;
});

describe("choosing a test", () => {
  it("lists subjects and topics with question counts per level", async () => {
    const cards = await listSubjectCards();
    expect(cards).toEqual([{ id: expect.any(Number), name: "Physics", topics: 2, questions: 7 }]);
    const subject = await getSubjectWithTopics(cards[0].id);
    expect(subject?.topics).toEqual([
      { id: forcesId, name: "Forces", asCount: 2, a2Count: 0 },
      { id: motionId, name: "Motion", asCount: 4, a2Count: 1 },
    ]);
    expect(await getSubjectWithTopics(999999)).toBeNull();
  });
});

describe("starting and resuming", () => {
  it("creates an in-progress attempt with one empty answer per question", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, motionId, "AS");
    expect(r).toMatchObject({ ok: true, resumed: false });
    if (!r.ok) return;
    const a = await rows("SELECT status, level, topic_id FROM attempts WHERE id = $1", [r.attemptId]);
    expect(a).toEqual([{ status: "in_progress", level: "AS", topic_id: motionId }]);
    expect(await rows("SELECT 1 FROM answers WHERE attempt_id = $1 AND answer_text = ''", [r.attemptId])).toHaveLength(4);
  });

  it("starting the same test again RESUMES it instead of creating a duplicate", async () => {
    const s = await newStudent();
    const first = await startOrResumeAttempt(s, motionId, "AS");
    const second = await startOrResumeAttempt(s, motionId, "AS");
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.attemptId).toBe(first.attemptId);
    expect(second.resumed).toBe(true);
    expect(await rows("SELECT 1 FROM attempts WHERE user_id = $1", [s])).toHaveLength(1);
    expect(await rows("SELECT 1 FROM answers WHERE attempt_id = $1", [first.attemptId])).toHaveLength(4); // no doubled answers
  });

  it("two start requests at the same moment (double click) still make ONE attempt", async () => {
    const s = await newStudent();
    const [a, b] = await Promise.all([startOrResumeAttempt(s, forcesId, null), startOrResumeAttempt(s, forcesId, null)]);
    expect(a.ok && b.ok && a.attemptId === b.attemptId).toBe(true);
    expect(await rows("SELECT 1 FROM attempts WHERE user_id = $1", [s])).toHaveLength(1);
  });

  it("the database itself refuses a second open attempt of the same test (safety net)", async () => {
    const s = await newStudent();
    const subjectId = (await rows("SELECT subject_id FROM topics WHERE id = $1", [motionId]))[0].subject_id;
    const insert = () => db.run("INSERT INTO attempts (user_id, subject_id, topic_id, level) VALUES ($1, $2, $3, NULL)", [s, subjectId, motionId]);
    await insert();
    await expect(insert()).rejects.toThrow(); // "both levels" (NULL) is still caught
  });

  it("a different level or topic is a different test; so is the same test after finishing", async () => {
    const s = await newStudent();
    const as = await startOrResumeAttempt(s, motionId, "AS");
    const both = await startOrResumeAttempt(s, motionId, null);
    const other = await startOrResumeAttempt(s, forcesId, "AS");
    expect(new Set([as, both, other].map((r) => (r.ok ? r.attemptId : 0))).size).toBe(3);
    if (!as.ok || !both.ok) return;
    expect(await rows("SELECT 1 FROM answers WHERE attempt_id = $1", [both.attemptId])).toHaveLength(5); // AS + A2

    await finishAttempt(as.attemptId, s);
    const again = await startOrResumeAttempt(s, motionId, "AS");
    expect(again).toMatchObject({ ok: true, resumed: false });
    expect(again.ok && again.attemptId).not.toBe(as.attemptId);
  });

  it("refuses a topic or level with no questions", async () => {
    const s = await newStudent();
    expect(await startOrResumeAttempt(s, forcesId, "A2")).toMatchObject({ ok: false });
    expect(await startOrResumeAttempt(s, 999999, null)).toMatchObject({ ok: false });
  });

  it("the Start form action sends the student to their test (and marks a resume)", async () => {
    const s = await newStudent();
    asStudent(s);
    const form = new FormData();
    form.set("topic_id", String(forcesId));
    form.set("subject_id", "1");
    form.set("level", "AS");
    await expect(startTestAction(form)).rejects.toThrow(/^REDIRECT:\/test\/\d+$/);
    await expect(startTestAction(form)).rejects.toThrow(/^REDIRECT:\/test\/\d+\?resumed=1$/);
    form.set("level", "A2"); // no A2 questions in Forces
    await expect(startTestAction(form)).rejects.toThrow("REDIRECT:/subjects/1?notice=empty");
  });
});

describe("autosave", () => {
  it("stores answers, and the test page gets them back", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, motionId, "AS");
    if (!r.ok) throw new Error("no attempt");
    const q = await questionId("Define velocity.");
    expect(await saveAnswer(s, r.attemptId, q, "first draft")).toBe("saved");
    expect(await saveAnswer(s, r.attemptId, q, "second draft")).toBe("saved"); // overwrites
    const test = await getTestForUser(r.attemptId, s);
    expect(test?.questions.find((x) => x.id === q)?.answer).toBe("second draft");
    expect(test?.attempt).toMatchObject({ status: "in_progress", subject: "Physics", topic: "Motion", level: "AS" });
  });

  it("checks answers: mcq must be a real option number; short and long have length limits", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, motionId, "AS");
    if (!r.ok) throw new Error("no attempt");
    const mcq = await questionId("Which quantity is a scalar?"); // 4 options: 0-3
    expect(await saveAnswer(s, r.attemptId, mcq, "3")).toBe("saved");
    expect(await saveAnswer(s, r.attemptId, mcq, "")).toBe("saved"); // un-choosing is fine
    expect(await saveAnswer(s, r.attemptId, mcq, "4")).toBe("invalid"); // there is no 5th option
    expect(await saveAnswer(s, r.attemptId, mcq, "Speed")).toBe("invalid");
    expect(await saveAnswer(s, r.attemptId, mcq, "-1")).toBe("invalid");
    const short = await questionId("State the SI unit of force.");
    expect(await saveAnswer(s, r.attemptId, short, "x".repeat(501))).toBe("invalid");
    const long = await questionId("Define velocity.");
    expect(await saveAnswer(s, r.attemptId, long, "x".repeat(20_001))).toBe("invalid");
    expect(await saveAnswer(s, r.attemptId, long, "x".repeat(20_000))).toBe("saved");
  });

  it("a late, OLDER save can never overwrite a newer answer (out-of-order requests)", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, motionId, "AS");
    if (!r.ok) throw new Error("no attempt");
    const q = await questionId("Define velocity.");
    const text = async () => (await getTestForUser(r.attemptId, s))?.questions.find((x) => x.id === q)?.answer;

    expect(await saveAnswer(s, r.attemptId, q, "newer text", 2_000)).toBe("saved");
    expect(await saveAnswer(s, r.attemptId, q, "OLD text arriving late", 1_000)).toBe("stale"); // ignored
    expect(await text()).toBe("newer text");
    expect(await saveAnswer(s, r.attemptId, q, "newer text", 2_000)).toBe("saved"); // the same save sent twice is fine
    expect(await saveAnswer(s, r.attemptId, q, "newest text", 3_000)).toBe("saved");
    expect(await text()).toBe("newest text");

    // Through the action a stale save counts as "ok" (nothing was lost), and bad numbers are refused.
    asStudent(s);
    expect(await saveAnswerAction(r.attemptId, q, "older again", 500)).toEqual({ ok: true });
    expect(await text()).toBe("newest text");
    expect(await saveAnswerAction(r.attemptId, q, "x", 0)).toEqual({ ok: false, reason: "invalid" });
    expect(await saveAnswerAction(r.attemptId, q, "x", Number.NaN)).toEqual({ ok: false, reason: "invalid" });
  });

  it("a question that is not part of the attempt cannot be saved into it", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, motionId, "AS");
    if (!r.ok) throw new Error("no attempt");
    const a2Question = await questionId("State Newton's first law."); // A2: not in an AS-only attempt
    expect(await saveAnswer(s, r.attemptId, a2Question, "hello")).toBe("invalid");
  });

  it("the save action returns a result instead of throwing, and needs a logged-in student", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, forcesId, "AS");
    if (!r.ok) throw new Error("no attempt");
    const q = await questionId("What is the SI unit of energy?");
    asStudent(s);
    expect(await saveAnswerAction(r.attemptId, q, "joule", Date.now())).toEqual({ ok: true });
    auth.user = null;
    expect(await saveAnswerAction(r.attemptId, q, "joule", Date.now())).toEqual({ ok: false, reason: "login" });
  });
});

describe("a student can only use their OWN attempts", () => {
  it("another student cannot read, save into, finish or see the status of someone else's attempt", async () => {
    const owner = await newStudent();
    const intruder = await newStudent();
    const r = await startOrResumeAttempt(owner, motionId, "AS");
    if (!r.ok) throw new Error("no attempt");
    const q = await questionId("Define velocity.");
    await saveAnswer(owner, r.attemptId, q, "owner's own words");

    // read
    expect(await getTestForUser(r.attemptId, intruder)).toBeNull();
    expect(await getResultsForUser(r.attemptId, intruder)).toBeNull();
    expect(await getAttemptStatus(r.attemptId, intruder)).toBeNull();
    // save
    expect(await saveAnswer(intruder, r.attemptId, q, "HACKED")).toBe("not_found");
    // finish
    expect(await finishAttempt(r.attemptId, intruder)).toEqual({ result: "not_found" });

    // ...and nothing changed for the owner
    const test = await getTestForUser(r.attemptId, owner);
    expect(test?.attempt.status).toBe("in_progress");
    expect(test?.questions.find((x) => x.id === q)?.answer).toBe("owner's own words");
    expect(await listMyAttempts(intruder)).toEqual([]);
  });

  it("the same holds through the server actions and the status route", async () => {
    const owner = await newStudent();
    const intruder = await newStudent();
    const r = await startOrResumeAttempt(owner, forcesId, "AS");
    if (!r.ok) throw new Error("no attempt");
    const q = await questionId("What is the SI unit of energy?");
    const params = { params: Promise.resolve({ id: String(r.attemptId) }) };

    asStudent(intruder);
    expect(await saveAnswerAction(r.attemptId, q, "HACKED", Date.now())).toEqual({ ok: false, reason: "not_found" });
    expect(await finishAttemptAction(r.attemptId)).toEqual({ ok: false, error: "Unknown test." });
    expect((await statusRoute(new Request("http://x"), params)).status).toBe(404);

    asStudent(owner);
    expect((await statusRoute(new Request("http://x"), params)).status).toBe(200);
    auth.user = null;
    expect((await statusRoute(new Request("http://x"), params)).status).toBe(401);

    expect((await rows("SELECT status FROM attempts WHERE id = $1", [r.attemptId]))[0].status).toBe("in_progress");
    expect((await rows("SELECT answer_text FROM answers WHERE attempt_id = $1 AND question_id = $2", [r.attemptId, q]))[0].answer_text).toBe("");
  });

  it("an admin is not a student: student pages send them to /admin", async () => {
    auth.user = { id: 1, role: "admin" };
    const form = new FormData();
    form.set("topic_id", String(motionId));
    await expect(startTestAction(form)).rejects.toThrow("REDIRECT:/admin");
  });
});

describe("Finish: instant marking by code", () => {
  it("marks mcq and short answers at once; a written answer waits and the attempt is queued", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, motionId, "AS");
    if (!r.ok) throw new Error("no attempt");
    await answer(s, r.attemptId, {
      "Define velocity.": "It is speed with a direction.",
      "State the SI unit of force.": "  NEWTON ", // different case and spaces: still right
      "Which quantity is a scalar?": "2", // Speed: correct
      "Which quantity is a vector?": "0", // Mass: wrong
    });

    asStudent(s);
    expect(await finishAttemptAction(r.attemptId)).toEqual({ ok: true, path: `/test/${r.attemptId}/results` });

    const marks = await rows(
      `SELECT q.text, ans.mark, ans.marked_by FROM answers ans JOIN questions q ON q.id = ans.question_id
        WHERE ans.attempt_id = $1 ORDER BY q.id`,
      [r.attemptId],
    );
    expect(marks).toEqual([
      { text: "Define velocity.", mark: null, marked_by: null }, // waits for the AI (phase 4)
      { text: "State the SI unit of force.", mark: 1, marked_by: "code" },
      { text: "Which quantity is a scalar?", mark: 1, marked_by: "code" },
      { text: "Which quantity is a vector?", mark: 0, marked_by: "code" },
    ]);

    const attempt = (await rows("SELECT status, finished_at, queued_at, total_mark, max_total, done_at FROM attempts WHERE id = $1", [r.attemptId]))[0];
    expect(attempt.status).toBe("queued");
    expect(attempt.finished_at).toBeTruthy();
    expect(attempt.queued_at).toBeTruthy();
    expect(attempt.max_total).toBe(7); // 3 + 1 + 1 + 2
    expect(attempt.total_mark).toBeNull(); // the total is added up when marking is complete
    expect(attempt.done_at).toBeNull();
  });

  it("with no written answers the attempt is done at once, with totals", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, forcesId, "AS");
    if (!r.ok) throw new Error("no attempt");
    await answer(s, r.attemptId, { "What is the SI unit of pressure?": "0", "What is the SI unit of energy?": "J" });
    expect(await finishAttempt(r.attemptId, s)).toEqual({ result: "finished", status: "done" });

    const attempt = (await rows("SELECT status, total_mark, max_total, done_at FROM attempts WHERE id = $1", [r.attemptId]))[0];
    expect(attempt).toMatchObject({ status: "done", total_mark: 2, max_total: 2 });
    expect(attempt.done_at).toBeTruthy();
  });

  it("unanswered questions score 0; a BLANK written answer is 0 straight away and needs no AI", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, motionId, null); // AS + A2: two written questions
    if (!r.ok) throw new Error("no attempt");
    expect(await finishAttempt(r.attemptId, s)).toEqual({ result: "finished", status: "done" });
    const attempt = (await rows("SELECT status, total_mark, max_total FROM attempts WHERE id = $1", [r.attemptId]))[0];
    expect(attempt).toMatchObject({ status: "done", total_mark: 0, max_total: 9 }); // 3+1+1+2+2
    expect(await rows("SELECT 1 FROM answers WHERE attempt_id = $1 AND marked_by = 'code' AND mark = 0", [r.attemptId])).toHaveLength(5);
  });

  it("a wrong short answer and a wrong mcq choice get 0", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, forcesId, "AS");
    if (!r.ok) throw new Error("no attempt");
    await answer(s, r.attemptId, { "What is the SI unit of pressure?": "1", "What is the SI unit of energy?": "joules" });
    await finishAttempt(r.attemptId, s);
    expect((await rows("SELECT total_mark FROM attempts WHERE id = $1", [r.attemptId]))[0].total_mark).toBe(0);
  });
});

describe("a finished attempt can no longer be edited", () => {
  it("rejects saves and a second Finish, and changes nothing", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, forcesId, "AS");
    if (!r.ok) throw new Error("no attempt");
    const q = await questionId("What is the SI unit of energy?");
    await answer(s, r.attemptId, { "What is the SI unit of energy?": "joule" });
    await finishAttempt(r.attemptId, s);
    const before = await rows("SELECT id, answer_text, mark, marked_at FROM answers WHERE attempt_id = $1 ORDER BY id", [r.attemptId]);

    expect(await saveAnswer(s, r.attemptId, q, "changed after finishing")).toBe("finished");
    asStudent(s);
    expect(await saveAnswerAction(r.attemptId, q, "changed after finishing", Date.now())).toEqual({ ok: false, reason: "finished" });
    expect(await finishAttempt(r.attemptId, s)).toEqual({ result: "already_finished" }); // double click: harmless

    expect(await rows("SELECT id, answer_text, mark, marked_at FROM answers WHERE attempt_id = $1 ORDER BY id", [r.attemptId])).toEqual(before);
  });
});

describe("results, history and progress", () => {
  it("the results show instant marks and no scheme; polling sees the status", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, motionId, "AS");
    if (!r.ok) throw new Error("no attempt");
    await answer(s, r.attemptId, { "Define velocity.": "words", "Which quantity is a scalar?": "2" });
    await finishAttempt(r.attemptId, s);

    const results = await getResultsForUser(r.attemptId, s);
    expect(results?.attempt.status).toBe("queued");
    const byText = Object.fromEntries((results?.rows ?? []).map((row) => [row.text, row]));
    expect(byText["Which quantity is a scalar?"]).toMatchObject({ mark: 1, markedBy: "code", answer: "2" });
    expect(byText["Define velocity."]).toMatchObject({ mark: null, markedBy: null });

    asStudent(s);
    const res = await statusRoute(new Request("http://x"), { params: Promise.resolve({ id: String(r.attemptId) }) });
    expect(await res.json()).toEqual({ status: "queued" });
  });

  it("history lists my attempts newest first; progress counts only DONE attempts", async () => {
    const s = await newStudent();
    const forces = await startOrResumeAttempt(s, forcesId, "AS");
    const motion = await startOrResumeAttempt(s, motionId, "AS");
    if (!forces.ok || !motion.ok) throw new Error("no attempt");
    await answer(s, forces.attemptId, { "What is the SI unit of pressure?": "0", "What is the SI unit of energy?": "joule" });
    await finishAttempt(forces.attemptId, s); // done: 2/2
    await answer(s, motion.attemptId, { "Define velocity.": "words" });
    await finishAttempt(motion.attemptId, s); // queued: not counted yet

    const history = await listMyAttempts(s);
    expect(history.map((a) => a.status).sort()).toEqual(["done", "queued"]);
    expect(await listMyAttempts(s, true)).toEqual([]); // nothing unfinished

    const progress = await getMyProgress(s);
    expect(progress.points).toHaveLength(1);
    expect(progress.points[0]).toMatchObject({ percent: 100, label: "Physics - Forces (AS)", provisional: false });
    expect(progress.bySubject).toEqual([{ label: "Physics", percent: 100, count: 1 }]);
  });

  it("an answer flagged needs_review makes that attempt's dot provisional", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, forcesId, "AS");
    if (!r.ok) throw new Error("no attempt");
    await finishAttempt(r.attemptId, s);
    await db.run("UPDATE answers SET needs_review = true WHERE attempt_id = $1 AND id = (SELECT min(id) FROM answers WHERE attempt_id = $1)", [r.attemptId]);
    expect((await getMyProgress(s)).points[0].provisional).toBe(true);
  });
});

describe("the marking scheme never reaches the student", () => {
  it("nothing a student page or action receives contains scheme wording or a 'correct answer' field", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, motionId, null);
    if (!r.ok) throw new Error("no attempt");
    await answer(s, r.attemptId, {
      "Define velocity.": "my own words",
      "State the SI unit of force.": "wrong",
      "Which quantity is a scalar?": "0",
      "Which quantity is a vector?": "1",
    });

    // Everything the student-facing code can return, before AND after finishing.
    const seen: unknown[] = [];
    seen.push(await listSubjectCards());
    seen.push(await getSubjectWithTopics((await listSubjectCards())[0].id));
    seen.push(await getTestForUser(r.attemptId, s)); // while taking the test
    asStudent(s);
    seen.push(await saveAnswerAction(r.attemptId, await questionId("Define velocity."), "more words", Date.now()));
    seen.push(await finishAttemptAction(r.attemptId));
    seen.push(await getResultsForUser(r.attemptId, s)); // after finishing
    seen.push(await listMyAttempts(s));
    seen.push(await getMyProgress(s));
    seen.push(await (await statusRoute(new Request("http://x"), { params: Promise.resolve({ id: String(r.attemptId) }) })).json());

    const text = JSON.stringify(seen);
    expect(text).not.toContain(POINT);
    expect(text).not.toContain(ANSWER);
    // ...and no field is even NAMED like the scheme. ("points" is left out of this name check on
    // purpose: the progress chart's list of dots is called points. Scheme point TEXT is caught above.)
    const keys = [...allKeys(seen)];
    expect(keys.filter((k) => /correct|accepted|scheme|awarded/i.test(k))).toEqual([]);
  });

  it("the test page's questions have exactly the fields a student may see", async () => {
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, motionId, "AS");
    if (!r.ok) throw new Error("no attempt");
    const test = await getTestForUser(r.attemptId, s);
    for (const q of test?.questions ?? []) {
      expect(Object.keys(q).sort()).toEqual(["answer", "blankCount", "id", "imageUrl", "items", "maxMarks", "options", "sent", "text", "type"]);
    }
  });
});
