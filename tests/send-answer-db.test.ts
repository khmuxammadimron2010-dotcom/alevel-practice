// "Send to teacher": a student sends ONE ready answer while the test is still going; a teacher can check it at once; the
// answer is locked for the student; the student sees no mark until the whole test is checked and finished.
// In-memory Postgres, MARKING_MODE=teacher.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.MARKING_MODE = "teacher";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { resetRequest, seedWorld, type World } from "./security/env";
import { getCheckAccess, getCheckingSummary, listTestsToCheck, saveCheck } from "@/lib/admin/checking";
import { finishAttempt } from "@/lib/marking/finish";
import { getResultsForUser, getTestForUser, restartAttemptWithNewQuestions, saveAnswer, sendAnswer, startOrResumeAttempt } from "@/lib/student/attempts";

let w: World;
let teacher: number;

const one = async (sql: string, params: unknown[] = []) => (await w.rows(sql, params))[0];

async function startTest(student = w.alice): Promise<{ attemptId: number; answerIds: Record<number, number> }> {
  const r = await startOrResumeAttempt(student, w.topicId, null);
  if (!r.ok) throw new Error("no attempt");
  const rows = await w.rows("SELECT id, question_id FROM answers WHERE attempt_id = $1", [r.attemptId]);
  return { attemptId: r.attemptId, answerIds: Object.fromEntries(rows.map((x) => [x.question_id as number, x.id as number])) };
}

beforeAll(async () => {
  w = await seedWorld();
  teacher = (await one("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ('t@test.invalid', 'Tea', 'x', 'teacher', 'approved') RETURNING id")).id as number;
  await w.db.run("INSERT INTO teacher_subjects (teacher_id, subject_id) VALUES ($1, $2)", [teacher, w.subjectId]);
}, 60_000);
beforeEach(async () => {
  resetRequest();
  process.env.MARKING_MODE = "teacher";
  await w.db.run("DELETE FROM attempts");
});

describe("student side", () => {
  it("an empty answer cannot be sent; a written one can, and is then locked", async () => {
    const { attemptId } = await startTest();
    expect(await sendAnswer(w.alice, attemptId, w.q.short)).toBe("empty");
    expect(await saveAnswer(w.alice, attemptId, w.q.short, "8")).toBe("saved");
    expect(await sendAnswer(w.alice, attemptId, w.q.short)).toBe("sent");
    expect(await sendAnswer(w.alice, attemptId, w.q.short)).toBe("already");
    // locked: a later edit is refused and the stored text does not change
    expect(await saveAnswer(w.alice, attemptId, w.q.short, "9")).toBe("locked");
    expect((await one("SELECT answer_text FROM answers WHERE attempt_id = $1 AND question_id = $2", [attemptId, w.q.short])).answer_text).toBe("8");
    // the page data says which answers are sent
    const test = await getTestForUser(attemptId, w.alice);
    expect(test!.questions.find((x) => x.id === w.q.short)!.sent).toBe(true);
    expect(test!.questions.find((x) => x.id === w.q.long)!.sent).toBe(false);
  });

  it("nobody can send somebody else's answer, or in auto-marking mode, or after finishing", async () => {
    const { attemptId } = await startTest();
    await saveAnswer(w.alice, attemptId, w.q.short, "8");
    expect(await sendAnswer(w.bob, attemptId, w.q.short)).toBe("not_found");
    expect((await one("SELECT count(*)::int AS n FROM answers WHERE attempt_id = $1 AND sent_at IS NOT NULL", [attemptId])).n).toBe(0);
    process.env.MARKING_MODE = "auto";
    expect(await sendAnswer(w.alice, attemptId, w.q.short)).toBe("not_found");
    process.env.MARKING_MODE = "teacher";
    await finishAttempt(attemptId, w.alice);
    expect(await sendAnswer(w.alice, attemptId, w.q.short)).toBe("finished");
  });

  it("an unfinished test with a sent answer is not thrown away by 'start again'", async () => {
    const { attemptId } = await startTest();
    await saveAnswer(w.alice, attemptId, w.q.short, "8");
    await sendAnswer(w.alice, attemptId, w.q.short);
    await w.db.run("UPDATE questions SET retired_at = now() WHERE id = $1", [w.q.long]);
    const r = await restartAttemptWithNewQuestions(w.alice, attemptId);
    expect(r).toMatchObject({ ok: false });
    expect((await one("SELECT count(*)::int AS n FROM attempts WHERE id = $1", [attemptId])).n).toBe(1);
    await w.db.run("UPDATE questions SET retired_at = NULL WHERE id = $1", [w.q.long]);
  });
});

describe("teacher side", () => {
  it("a sent answer puts the unfinished test in the list; unsent answers stay hidden and cannot be marked", async () => {
    const { attemptId, answerIds } = await startTest();
    expect((await listTestsToCheck({ id: teacher, role: "teacher" }, { all: true, page: 1 })).total).toBe(0);
    await saveAnswer(w.alice, attemptId, w.q.short, "8");
    await saveAnswer(w.alice, attemptId, w.q.long, "draft not sent");
    await sendAnswer(w.alice, attemptId, w.q.short);

    const list = await listTestsToCheck({ id: teacher, role: "teacher" }, { all: true, page: 1 });
    expect(list.total).toBe(1);
    expect(list.rows[0]).toMatchObject({ attemptId, inProgress: true });
    expect((await getCheckingSummary(teacher)).waiting).toBe(1);
    expect(await getCheckAccess(teacher, attemptId)).toMatchObject({ state: "waiting", inProgress: true });

    // marking the sent answer works; the unsent one is ignored even if its id is posted
    const entry = (id: number) => ({ markText: id === answerIds[w.q.short] || id === answerIds[w.q.long] ? "1" : null, feedbackText: null });
    expect(await saveCheck({ viewerId: teacher, attemptId, finish: false, entry })).toEqual({ ok: true });
    const rows = await w.rows("SELECT question_id, mark FROM answers WHERE attempt_id = $1", [attemptId]);
    expect(rows.find((r) => r.question_id === w.q.short)!.mark).toBe(1);
    expect(rows.find((r) => r.question_id === w.q.long)!.mark).toBeNull();

    // it leaves the list once every sent answer is marked, and the test cannot be finished while the student works
    expect((await listTestsToCheck({ id: teacher, role: "teacher" }, { all: true, page: 1 })).total).toBe(0);
    const early = await saveCheck({ viewerId: teacher, attemptId, finish: true, entry });
    expect(early.ok).toBe(false);
    expect((await one("SELECT status FROM attempts WHERE id = $1", [attemptId])).status).toBe("in_progress");
  });

  it("a test with nothing sent is not visible to teachers", async () => {
    const { attemptId } = await startTest();
    expect(await getCheckAccess(teacher, attemptId)).toBeNull();
    expect(await saveCheck({ viewerId: teacher, attemptId, finish: false, entry: () => ({ markText: "1", feedbackText: null }) })).toMatchObject({ ok: false, reason: "not_found" });
  });

  it("the student sees no mark until the whole test is checked; marks given early are kept when the test is finished", async () => {
    const { attemptId, answerIds } = await startTest();
    await saveAnswer(w.alice, attemptId, w.q.short, "8");
    await sendAnswer(w.alice, attemptId, w.q.short);
    await saveCheck({ viewerId: teacher, attemptId, finish: false, entry: (id) => ({ markText: id === answerIds[w.q.short] ? "1" : null, feedbackText: "good" }) });

    await finishAttempt(attemptId, w.alice);
    expect((await one("SELECT status FROM attempts WHERE id = $1", [attemptId])).status).toBe("queued");
    expect((await one("SELECT mark FROM answers WHERE id = $1", [answerIds[w.q.short]])).mark).toBe(1);
    const before = await getResultsForUser(attemptId, w.alice);
    expect(JSON.stringify(before)).not.toContain("good"); // no feedback / mark while it is waiting

    // now the teacher marks the rest and finishes
    const finished = await saveCheck({ viewerId: teacher, attemptId, finish: true, entry: () => ({ markText: "0", feedbackText: null }) });
    expect(finished).toEqual({ ok: true });
    expect((await one("SELECT status FROM attempts WHERE id = $1", [attemptId])).status).toBe("done");
  });
});
