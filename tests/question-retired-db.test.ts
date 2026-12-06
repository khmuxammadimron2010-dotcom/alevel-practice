// Retired questions (migration 018, lib/admin/question-retire.ts). A retired question is left out of NEW tests and nothing else:
// existing attempts, answers, results and history keep working, nothing is deleted, and it can be restored.
// Runs on the in-memory Postgres (tests/helpers/pglite.ts); the real database is never touched.
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ user: null as null | { id: number; role: "student" | "admin" } }));
vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("@/lib/auth", () => ({ getActiveUser: async () => auth.user, getCurrentUser: async () => auth.user }));

import { memoryDb } from "./helpers/pglite";
import { GET as questionImageRoute } from "@/app/api/question-images/[id]/route";
import { countToAssign } from "@/lib/admin/question-owners";
import {
  classifyReplaceable,
  countRetired,
  findReplaceable,
  restoreRetired,
  retireReplaced,
  setQuestionRetired,
  sourceKey,
  type RetireCandidate,
} from "@/lib/admin/question-retire";
import { importQuestions, listQuestions } from "@/lib/admin/questions";
import { parseQuestionCsv } from "@/lib/admin/question-validation";
import { importTopicalPack } from "@/lib/admin/topical-import";
import { finishAttempt } from "@/lib/marking/finish";
import { getSubjectWithTopics, listSubjectCards } from "@/lib/student/catalog";
import { getResultsForUser, getTestForUser, listMyAttempts, saveAnswer, startOrResumeAttempt } from "@/lib/student/attempts";
import { getMyDashboardResults, getMyProgress } from "@/lib/student/progress";

// --- the matching rule on its own (no database) --------------------------------------

const cand = (id: number, text: string, maxMarks: number, over: Partial<RetireCandidate> = {}): RetireCandidate => ({
  id, topicId: 1, level: "AS", type: "long", text, maxMarks, hasImage: false, ...over,
});
const pic = (id: number, text: string, maxMarks: number, over: Partial<RetireCandidate> = {}) => cand(id, text, maxMarks, { hasImage: true, ...over });
const SRC = "May/June 2021 · Paper 11 · Question 1";

describe("sourceKey", () => {
  it("cuts the first line right after 'Question <n>'", () => {
    expect(sourceKey(`${SRC}\nAnswer the question [5]`)).toBe(SRC);
    expect(sourceKey(`${SRC}(d)(i)\nexplain`)).toBe(SRC);
    expect(sourceKey("Oct/Nov 2022 · Paper 12 · Question 12 (b)")).toBe("Oct/Nov 2022 · Paper 12 · Question 12");
    expect(sourceKey("Question7")).toBe("Question7");
  });
  it("a first line without 'Question <n>' has no key (a later line does not count)", () => {
    expect(sourceKey("What is a bit?")).toBeNull();
    expect(sourceKey("Intro line\nQuestion 3")).toBeNull();
    expect(sourceKey("Question X")).toBeNull();
    expect(sourceKey("")).toBeNull();
  });
});

describe("classifyReplaceable (pure rule)", () => {
  it("full coverage = replaceable; text versions may carry a suffix such as (d)(i)", () => {
    const r = classifyReplaceable([pic(1, `${SRC}\nAnswer each part`, 5), cand(2, `${SRC}(a)\nx`, 3), cand(3, `${SRC}(b)\ny`, 2)]);
    expect(r).toEqual({ replaceable: 1, partial: 0, unmatched: 0, ids: [1] });
  });
  it("more marks than the picture question is still full coverage", () => {
    expect(classifyReplaceable([pic(1, SRC, 4), cand(2, SRC, 6)]).ids).toEqual([1]);
  });
  it("fewer marks = partial (stays); no text version = unmatched (stays)", () => {
    expect(classifyReplaceable([pic(1, SRC, 5), cand(2, `${SRC}(a)`, 3)])).toEqual({ replaceable: 0, partial: 1, unmatched: 0, ids: [] });
    expect(classifyReplaceable([pic(1, SRC, 5)])).toEqual({ replaceable: 0, partial: 0, unmatched: 1, ids: [] });
  });
  it("a different topic, level or question number does not match; Question 1 never matches Question 12", () => {
    for (const other of [
      cand(2, SRC, 5, { topicId: 2 }),
      cand(2, SRC, 5, { level: "A2" }),
      cand(2, "May/June 2021 · Paper 11 · Question 2", 5),
      cand(2, "May/June 2021 · Paper 11 · Question 12", 5),
    ]) {
      expect(classifyReplaceable([pic(1, SRC, 5), other]), JSON.stringify(other)).toEqual({ replaceable: 0, partial: 0, unmatched: 1, ids: [] });
    }
  });
  it("a picture question without 'Question <n>' never matches, and only LONG picture questions are looked at", () => {
    expect(classifyReplaceable([pic(1, "Some old wording", 2), cand(2, "Some old wording", 2)])).toEqual({ replaceable: 0, partial: 0, unmatched: 1, ids: [] });
    expect(classifyReplaceable([pic(1, SRC, 2, { type: "mcq" }), cand(2, SRC, 2)])).toEqual({ replaceable: 0, partial: 0, unmatched: 0, ids: [] });
  });
  it("a question with an image is never a text version", () => {
    expect(classifyReplaceable([pic(1, SRC, 2), pic(2, `${SRC}(a)`, 2, { type: "short" })]).unmatched).toBe(1);
  });
});

// --- database -------------------------------------------------------------------------

let db: Awaited<ReturnType<typeof memoryDb>>;
const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;
const one = async (sql: string, params: unknown[] = []) => (await rows(sql, params))[0];

const ids = { admin: 0, student: 0, other: 0, cls: 0, cs: 0, physics: 0, data: 0, nets: 0, motion: 0 };
const q: Record<string, number> = {};

async function addQuestion(key: string, topicId: number, level: string, type: string, text: string, marks: number, picture = false) {
  const r = await one(
    "INSERT INTO questions (topic_id, level, type, text, max_marks, owner_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
    [topicId, level, type, text, marks, ids.admin],
  );
  const id = r.id as number;
  if (picture) {
    await rows("UPDATE questions SET image_url = $2 WHERE id = $1", [id, `/api/question-images/${id}?v=abc`]);
    await rows("INSERT INTO question_images (question_id, content_type, data, version) VALUES ($1, 'image/png', $2, 'abc')", [id, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])]);
    await rows("INSERT INTO mark_schemes (question_id, image, image_type) VALUES ($1, $2, 'image/png')", [id, Buffer.from([0x89, 0x50, 0x4e, 0x47, 9])]);
  } else if (type === "short") {
    await rows("INSERT INTO mark_schemes (question_id, accepted_answers) VALUES ($1, '[\"ok\"]'::jsonb)", [id]);
  } else {
    await rows("INSERT INTO mark_schemes (question_id, points) VALUES ($1, '[\"SECRET-POINT\"]'::jsonb)", [id]);
  }
  q[key] = id;
}
const retiredAt = async (key: string) => (await one("SELECT retired_at FROM questions WHERE id = $1", [q[key]])).retired_at;
const counts = async () => ({
  questions: (await one("SELECT count(*)::int AS n FROM questions")).n,
  schemes: (await one("SELECT count(*)::int AS n FROM mark_schemes")).n,
  images: (await one("SELECT count(*)::int AS n FROM question_images")).n,
  answers: (await one("SELECT count(*)::int AS n FROM answers")).n,
  attempts: (await one("SELECT count(*)::int AS n FROM attempts")).n,
});

const SRC1 = "May/June 2021 · Paper 11 · Question 1";
const SRC2 = "May/June 2021 · Paper 11 · Question 2";
const SRC3 = "May/June 2021 · Paper 12 · Question 3";
const SRC4 = "May/June 2021 · Paper 12 · Question 4";

beforeAll(async () => {
  db = await memoryDb();
  ids.admin = (await one("INSERT INTO users (email, name, password_hash, role) VALUES ('a@x.test', 'Hakimov', 'x', 'admin') RETURNING id")).id as number;
  ids.cls = (await one("INSERT INTO classes (name) VALUES ('12A') RETURNING id")).id as number;
  ids.student = (await one("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('s@x.test', 'Sam', 'x', 'student', $1) RETURNING id", [ids.cls])).id as number;
  ids.other = (await one("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('o@x.test', 'Olly', 'x', 'student', $1) RETURNING id", [ids.cls])).id as number;
  ids.cs = (await one("INSERT INTO subjects (name) VALUES ('Computer Science') RETURNING id")).id as number;
  ids.physics = (await one("INSERT INTO subjects (name) VALUES ('Physics') RETURNING id")).id as number;
  ids.data = (await one("INSERT INTO topics (subject_id, name) VALUES ($1, '1.1 Data') RETURNING id", [ids.cs])).id as number;
  ids.nets = (await one("INSERT INTO topics (subject_id, name) VALUES ($1, '2.1 Networks') RETURNING id", [ids.cs])).id as number;
  ids.motion = (await one("INSERT INTO topics (subject_id, name) VALUES ($1, 'Motion') RETURNING id", [ids.physics])).id as number;

  // Computer Science, topic "1.1 Data", AS:
  await addQuestion("picFull", ids.data, "AS", "long", `${SRC1}\nAnswer each part: (a) [3], (b) [2]`, 5, true); // covered fully by two text versions
  await addQuestion("txtFullA", ids.data, "AS", "long", `${SRC1}(a)\nExplain binary.`, 3);
  await addQuestion("txtFullB", ids.data, "AS", "short", `${SRC1}(b)\nWhat is a bit?`, 2);
  await addQuestion("picPartial", ids.data, "AS", "long", `${SRC2}\nAnswer each part`, 6, true); // text versions have fewer marks
  await addQuestion("txtPartial", ids.data, "AS", "long", `${SRC2}(a)\nx`, 4);
  await addQuestion("picNone", ids.data, "AS", "long", `${SRC3}\nAnswer the question [3]`, 3, true); // no text version at all
  // Same wording in another topic / level: they must NOT count as text versions of picNone / picOther.
  await addQuestion("txtOtherTopic", ids.nets, "AS", "long", `${SRC3}(a)\ny`, 3);
  await addQuestion("txtOtherLevel", ids.data, "A2", "long", `${SRC3}(b)\ny`, 3);
  // A text version that is already retired does not count either.
  await addQuestion("picOnlyRetired", ids.data, "AS", "long", `${SRC4}\nAnswer the question [2]`, 2, true);
  await addQuestion("txtRetired", ids.data, "AS", "long", `${SRC4}(a)\nz`, 2);
  await rows("UPDATE questions SET retired_at = now() WHERE id = $1", [q.txtRetired]);
  // A plain text question with no source line, and a physics question.
  await addQuestion("plain", ids.data, "AS", "short", "Which number system is base 2?", 1);
  await addQuestion("physicsPic", ids.motion, "AS", "long", `${SRC1}\nAnswer the question [2]`, 2, true);
  await addQuestion("physicsTxt", ids.motion, "AS", "long", `${SRC1}(a)\nq`, 2);
});

describe("findReplaceable / retireReplaced / restore (database)", () => {
  it("classifies a subject's picture questions (retired text versions and other topics / levels do not count)", async () => {
    const r = await findReplaceable(ids.cs);
    expect(r).toEqual({ replaceable: 1, partial: 1, unmatched: 2, ids: [q.picFull] });
    // Physics is separate: its own picture question has its own text version.
    expect(await findReplaceable(ids.physics)).toEqual({ replaceable: 1, partial: 0, unmatched: 0, ids: [q.physicsPic] });
    expect(await findReplaceable(999_999)).toEqual({ replaceable: 0, partial: 0, unmatched: 0, ids: [] });
    expect(await findReplaceable(Number.NaN)).toEqual({ replaceable: 0, partial: 0, unmatched: 0, ids: [] });
  });

  it("finding changes nothing", async () => {
    await findReplaceable(ids.cs);
    expect((await rows("SELECT id FROM questions WHERE retired_at IS NOT NULL")).map((r) => r.id)).toEqual([q.txtRetired]);
  });

  it("retireReplaced refuses when the count is not the one confirmed, and changes nothing", async () => {
    const before = await counts();
    for (const wrong of [0, 2, -1, Number.NaN]) {
      expect(await retireReplaced(ids.admin, ids.cs, wrong)).toEqual({ ok: false, changed: 0, found: 1 });
    }
    expect(await retiredAt("picFull")).toBeNull();
    expect(await counts()).toEqual(before);
  });

  it("setQuestionRetired retires and restores one question (false when nothing changes)", async () => {
    expect(await setQuestionRetired(ids.admin, q.picNone, true)).toBe(true);
    const row = await one("SELECT retired_at, retired_by FROM questions WHERE id = $1", [q.picNone]);
    expect(row.retired_at).not.toBeNull();
    expect(row.retired_by).toBe(ids.admin);
    expect(await setQuestionRetired(ids.admin, q.picNone, true)).toBe(false); // already retired
    expect(await setQuestionRetired(ids.admin, q.picNone, false)).toBe(true);
    expect(await one("SELECT retired_at, retired_by FROM questions WHERE id = $1", [q.picNone])).toEqual({ retired_at: null, retired_by: null });
    expect(await setQuestionRetired(ids.admin, q.picNone, false)).toBe(false); // already in use
    for (const bad of [999_999, 0, -4, 1.5, 99_999_999_999]) expect(await setQuestionRetired(ids.admin, bad, true)).toBe(false);
  });

  it("retireReplaced retires exactly the replaceable ones and touches nothing else (not even updated_at or the owner)", async () => {
    const snapshot = async () => JSON.stringify(await rows("SELECT id, text, max_marks, owner_id, updated_at, image_url FROM questions ORDER BY id"));
    const before = await snapshot();
    const counted = await counts();
    const result = await retireReplaced(ids.admin, ids.cs, 1);
    expect(result).toEqual({ ok: true, changed: 1, found: 1 });
    expect(await snapshot()).toBe(before); // text, marks, owner, updated_at, image all unchanged
    expect(await counts()).toEqual(counted); // nothing deleted
    expect(await retiredAt("picFull")).not.toBeNull();
    expect((await one("SELECT retired_by FROM questions WHERE id = $1", [q.picFull])).retired_by).toBe(ids.admin);
    expect(await retiredAt("picPartial")).toBeNull();
    expect(await retiredAt("picNone")).toBeNull();
    expect(await retiredAt("physicsPic")).toBeNull(); // another subject
    // Run again: its text versions are still there, but it is retired already, so nothing is left to do.
    expect(await retireReplaced(ids.admin, ids.cs, 0)).toEqual({ ok: true, changed: 0, found: 0 });
    expect(await findReplaceable(ids.cs)).toMatchObject({ replaceable: 0, partial: 1, unmatched: 2 });
  });

  it("countRetired and restoreRetired work per subject", async () => {
    expect(await countRetired(ids.cs)).toBe(2); // picFull + the retired text version
    expect(await countRetired(ids.physics)).toBe(0);
    expect(await countRetired(999_999)).toBe(0);
    expect(await restoreRetired(ids.admin, ids.physics)).toBe(0);
    expect(await restoreRetired(ids.admin, ids.cs)).toBe(2);
    expect(await countRetired(ids.cs)).toBe(0);
    expect(await one("SELECT count(*)::int AS n FROM questions WHERE retired_at IS NOT NULL OR retired_by IS NOT NULL")).toEqual({ n: 0 });
    // restored: the picture question is replaceable again (and the old retired text version counts again too)
    expect((await findReplaceable(ids.cs)).ids).toContain(q.picFull);
    expect(await retireReplaced(ids.admin, ids.cs, (await findReplaceable(ids.cs)).replaceable)).toMatchObject({ ok: true });
  });
});

describe("the question list", () => {
  it("returns retiredAt, and the retired filter narrows to in use / retired (unset = all)", async () => {
    await restoreRetired(ids.admin, ids.cs);
    await setQuestionRetired(ids.admin, q.picNone, true);
    const all = await listQuestions({ subjectId: ids.cs, page: 1 });
    const active = await listQuestions({ subjectId: ids.cs, retired: "active", page: 1 });
    const retired = await listQuestions({ subjectId: ids.cs, retired: "retired", page: 1 });
    expect(all.total).toBe(active.total + retired.total);
    expect(retired.rows.map((r) => r.id)).toEqual([q.picNone]);
    expect(retired.rows[0].retiredAt).not.toBeNull();
    expect(active.rows.every((r) => r.retiredAt === null)).toBe(true);
    expect(all.rows.find((r) => r.id === q.picNone)?.retiredAt).not.toBeNull();
    await setQuestionRetired(ids.admin, q.picNone, false);
  });

  it("the Assign questions tool counts the same with the filter unset (retired questions are included, as before)", async () => {
    const teacher = (await one("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ('t@x.test', 'Tia', 'x', 'teacher', 'approved') RETURNING id")).id as number;
    await setQuestionRetired(ids.admin, q.picNone, true);
    const everything = (await one("SELECT count(*)::int AS n FROM questions")).n as number;
    expect(await countToAssign(teacher, "all", {})).toBe(everything);
    await setQuestionRetired(ids.admin, q.picNone, false);
  });
});

describe("students: new tests leave retired questions out", () => {
  it("subject cards and topic counts do not count retired questions", async () => {
    await restoreRetired(ids.admin, ids.cs);
    const full = (await listSubjectCards()).find((c) => c.id === ids.cs)!;
    const detail = await getSubjectWithTopics(ids.cs);
    const dataBefore = detail!.topics.find((t) => t.id === ids.data)!;

    await setQuestionRetired(ids.admin, q.txtFullA, true);
    await setQuestionRetired(ids.admin, q.txtOtherLevel, true); // an A2 question of "1.1 Data"
    const card = (await listSubjectCards()).find((c) => c.id === ids.cs)!;
    expect(card.questions).toBe(full.questions - 2);
    const dataAfter = (await getSubjectWithTopics(ids.cs))!.topics.find((t) => t.id === ids.data)!;
    expect(dataAfter.asCount).toBe(dataBefore.asCount - 1);
    expect(dataAfter.a2Count).toBe(dataBefore.a2Count - 1);
    await restoreRetired(ids.admin, ids.cs);
  });

  it("a topic with only retired questions is not offered; a subject with only retired questions disappears", async () => {
    await rows("UPDATE questions SET retired_at = now() WHERE id IN (SELECT q.id FROM questions q WHERE q.topic_id = $1)", [ids.nets]);
    const topics = (await getSubjectWithTopics(ids.cs))!.topics.map((t) => t.id);
    expect(topics).not.toContain(ids.nets);
    expect(topics).toContain(ids.data);

    await rows("UPDATE questions SET retired_at = now() WHERE id IN (SELECT q.id FROM questions q JOIN topics t ON t.id = q.topic_id WHERE t.subject_id = $1)", [ids.physics]);
    expect((await listSubjectCards()).map((c) => c.id)).not.toContain(ids.physics);
    expect(await getSubjectWithTopics(ids.physics)).toEqual({ id: ids.physics, name: "Physics", topics: [] });
    // an empty topic cannot be started
    expect(await startOrResumeAttempt(ids.student, ids.motion, null)).toMatchObject({ ok: false, reason: "empty" });
    expect(await startOrResumeAttempt(ids.student, ids.nets, "AS")).toMatchObject({ ok: false, reason: "empty" });
    expect((await one("SELECT count(*)::int AS n FROM attempts WHERE topic_id IN ($1, $2)", [ids.motion, ids.nets])).n).toBe(0);
    await restoreRetired(ids.admin, ids.physics);
    await restoreRetired(ids.admin, ids.cs);
  });

  it("a NEW attempt has no retired question; a level with only retired questions cannot be started", async () => {
    await setQuestionRetired(ids.admin, q.picPartial, true);
    const started = await startOrResumeAttempt(ids.other, ids.data, "AS");
    expect(started).toMatchObject({ ok: true, resumed: false });
    const attemptId = (started as { attemptId: number }).attemptId;
    const inTest = (await rows("SELECT question_id FROM answers WHERE attempt_id = $1", [attemptId])).map((r) => r.question_id);
    expect(inTest).not.toContain(q.picPartial);
    expect(inTest).toContain(q.picFull);
    expect(inTest.length).toBe((await one("SELECT count(*)::int AS n FROM questions WHERE topic_id = $1 AND level = 'AS' AND retired_at IS NULL", [ids.data])).n);

    await setQuestionRetired(ids.admin, q.txtOtherLevel, true); // the only A2 question of this topic
    expect(await startOrResumeAttempt(ids.student, ids.data, "A2")).toMatchObject({ ok: false, reason: "empty" });
    await restoreRetired(ids.admin, ids.cs);
  });

  it("the dashboard's 'Topics to practise' does not suggest a topic whose questions are all retired, but its progress is unchanged", async () => {
    const done = async (topicId: number, level: string, mark: number) =>
      (await one(
        `INSERT INTO attempts (user_id, subject_id, topic_id, level, status, total_mark, max_total, done_at)
         VALUES ($1, $2, $3, $4, 'done', $5, 10, now()) RETURNING id`,
        [ids.other, ids.cs, topicId, level, mark],
      )).id as number;
    await done(ids.data, "AS", 2);
    await done(ids.nets, "AS", 1);
    const before = await getMyDashboardResults(ids.other);
    expect(before.weakTopics.map((w) => w.topicId).sort()).toEqual([ids.data, ids.nets].sort());

    await rows("UPDATE questions SET retired_at = now() WHERE topic_id = $1", [ids.nets]); // "2.1 Networks": nothing left to practise
    await setQuestionRetired(ids.admin, q.picFull, true);
    const after = await getMyDashboardResults(ids.other);
    expect(after.weakTopics.map((w) => w.topicId)).toEqual([ids.data]);
    expect(after.weakTopics[0].startLevel).toBe("AS"); // AS still has questions in use
    expect(after.progress).toEqual(before.progress); // chart / averages unchanged: finished tests still count

    // The suggested level falls back to "both" when that level has nothing left.
    await rows("UPDATE questions SET retired_at = now() WHERE topic_id = $1 AND level = 'AS'", [ids.data]);
    await setQuestionRetired(ids.admin, q.txtOtherLevel, false);
    await rows("UPDATE questions SET retired_at = NULL WHERE id = $1", [q.txtOtherLevel]);
    expect((await getMyDashboardResults(ids.other)).weakTopics.map((w) => [w.topicId, w.startLevel])).toEqual([[ids.data, "both"]]);
    await restoreRetired(ids.admin, ids.cs);
    await rows("DELETE FROM attempts WHERE user_id = $1 AND status = 'done'", [ids.other]);
  });
});

describe("existing attempts, results and history are not affected", () => {
  it("an unfinished attempt keeps its questions, can be saved, resumed and finished after everything is retired; results and history stay the same", async () => {
    await restoreRetired(ids.admin, ids.cs);
    const started = await startOrResumeAttempt(ids.student, ids.data, "AS");
    const attemptId = (started as { attemptId: number }).attemptId;
    const before = await getTestForUser(attemptId, ids.student);
    const questionIds = before!.questions.map((x) => x.id);
    expect(questionIds).toContain(q.txtFullB);

    // Retire EVERYTHING in the subject while the test is open.
    await rows("UPDATE questions SET retired_at = now(), retired_by = $2 WHERE id IN (SELECT q.id FROM questions q JOIN topics t ON t.id = q.topic_id WHERE t.subject_id = $1)", [ids.cs, ids.admin]);
    expect((await listSubjectCards()).map((c) => c.id)).not.toContain(ids.cs);

    // Same questions, same shape, no new fields; only the count of replaced questions (for the "Start again" box) changes.
    const during = await getTestForUser(attemptId, ids.student);
    expect(during!.questions).toEqual(before!.questions);
    expect(before!.attempt.replacedCount).toBe(0);
    expect(during!.attempt).toEqual({ ...before!.attempt, replacedCount: questionIds.length });
    // "Start the same test again" resumes it, even though nothing is left to START.
    expect(await startOrResumeAttempt(ids.student, ids.data, "AS")).toEqual({ ok: true, attemptId, resumed: true });
    expect((await listMyAttempts(ids.student, true)).map((a) => a.id)).toContain(attemptId);

    // Autosave and Finish still work on retired questions; instant marking still runs.
    expect(await saveAnswer(ids.student, attemptId, q.txtFullB, "ok")).toBe("saved");
    expect(await saveAnswer(ids.student, attemptId, q.plain, "ok")).toBe("saved");
    expect(await finishAttempt(attemptId, ids.student)).toMatchObject({ result: "finished" });
    const results = await getResultsForUser(attemptId, ids.student);
    expect(results!.rows.map((r) => r.questionId)).toEqual(questionIds);
    expect(results!.rows.find((r) => r.questionId === q.txtFullB)).toMatchObject({ answer: "ok", mark: 2, markedBy: "code" });
    expect(results!.rows.find((r) => r.questionId === q.plain)).toMatchObject({ answer: "ok", mark: 1, markedBy: "code" });
    expect(results!.rows.length).toBe(before!.questions.length);

    // A finished test stays in history and in the chart.
    expect((await listMyAttempts(ids.student)).map((a) => a.id)).toContain(attemptId);
    await rows("UPDATE attempts SET status = 'done', total_mark = 3, max_total = $2, done_at = now() WHERE id = $1", [attemptId, results!.rows.reduce((sum, r) => sum + r.maxMarks, 0)]);
    const progress = await getMyProgress(ids.student);
    expect(progress.points.map((p) => p.id)).toContain(attemptId);

    const afterRestore = await restoreRetired(ids.admin, ids.cs);
    expect(afterRestore).toBeGreaterThan(0);
    expect(await getResultsForUser(attemptId, ids.student)).toEqual(results); // restoring changes nothing either
  });

  it("the question picture of a retired question is still served", async () => {
    await setQuestionRetired(ids.admin, q.picFull, true);
    auth.user = { id: ids.student, role: "student" };
    const res = await questionImageRoute(new Request("http://x"), { params: Promise.resolve({ id: String(q.picFull) }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    auth.user = null;
    await setQuestionRetired(ids.admin, q.picFull, false);
  });

  it("retiring deletes nothing", async () => {
    const before = await counts();
    await rows("UPDATE questions SET retired_at = now()");
    expect(await counts()).toEqual(before);
    await restoreRetired(ids.admin, ids.cs);
    await restoreRetired(ids.admin, ids.physics);
    expect(await counts()).toEqual(before);
  });
});

describe("re-uploading a retired question keeps it retired", () => {
  it("a CSV re-upload updates the question but leaves it retired", async () => {
    const csv = ["topic,level,type,question,max_marks,marking_scheme,options,correct_answer", `CSV topic,AS,long,Define a byte.,2,"eight bits\nunit of storage",,`].join("\n");
    const parsed = parseQuestionCsv(csv, "Computer Science");
    expect(parsed.errors).toEqual([]);
    const admin = { id: ids.admin, role: "admin" as const };
    await importQuestions(ids.cs, parsed.questions, admin);
    const id = (await one("SELECT id FROM questions WHERE text = 'Define a byte.'")).id as number;
    await setQuestionRetired(ids.admin, id, true);

    const edited = parseQuestionCsv(csv.replace(",2,", ",3,"), "Computer Science");
    expect(await importQuestions(ids.cs, edited.questions, admin)).toMatchObject({ created: 0, updated: 1 });
    const row = await one("SELECT max_marks, retired_at, retired_by FROM questions WHERE id = $1", [id]);
    expect(row.max_marks).toBe(3); // updated
    expect(row.retired_at).not.toBeNull(); // still retired
    expect(row.retired_by).toBe(ids.admin);
  });

  it("a topical-pack re-import updates the question but leaves it retired", async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(200, 3)]);
    const pack = (marks: number) => [{ topic: "9.9 Pack topic", text: `${SRC1}\nAnswer the question [${marks}]`, maxMarks: marks, image: png, imageVersion: "v1", schemeImage: png }];
    await importTopicalPack(ids.cs, "AS", pack(2), ids.admin);
    const id = (await one("SELECT id FROM questions WHERE topic_id = (SELECT id FROM topics WHERE name = '9.9 Pack topic')")).id as number;
    await setQuestionRetired(ids.admin, id, true);
    await importTopicalPack(ids.cs, "AS", [{ ...pack(2)[0], imageVersion: "v2" }], ids.admin);
    expect((await one("SELECT retired_at FROM questions WHERE id = $1", [id])).retired_at).not.toBeNull();
  });
});

describe("students get no new fields", () => {
  it("nothing a student receives mentions retirement", async () => {
    await restoreRetired(ids.admin, ids.cs);
    await setQuestionRetired(ids.admin, q.picPartial, true);
    const attemptId = (await one("SELECT id FROM attempts WHERE user_id = $1 ORDER BY id LIMIT 1", [ids.student])).id as number;
    const seen = JSON.stringify([
      await listSubjectCards(),
      await getSubjectWithTopics(ids.cs),
      await getTestForUser(attemptId, ids.student),
      await getResultsForUser(attemptId, ids.student),
      await listMyAttempts(ids.student),
      await getMyDashboardResults(ids.student),
    ]);
    expect(seen).not.toMatch(/retire/i);
  });

  it("student code only FILTERS on retired_at (never selects it, never touches retired_by)", () => {
    for (const file of fs.readdirSync(path.resolve(__dirname, "../lib/student"))) {
      const text = fs.readFileSync(path.resolve(__dirname, "../lib/student", file), "utf8");
      expect(text, file).not.toMatch(/retired_by|retiredAt|retiredBy|question-retire/);
      for (const line of text.split("\n")) {
        // outside comments, the only use is the filter itself (IS NULL = in use; IS NOT NULL only to COUNT replaced
        // questions of the student's own unfinished test for the "Start again" box): the timestamp is never selected
        if (/retired_at/.test(line) && !/^\s*(\/\/|\*)/.test(line)) expect(line, `${file}: ${line}`).toMatch(/q\.retired_at IS (NOT )?NULL/);
        expect(line, `${file}: ${line}`).not.toMatch(/(SELECT|,)\s*q?\.?retired_at\s*(,|AS|FROM|$)/i);
      }
    }
    const marking = fs.readdirSync(path.resolve(__dirname, "../lib/marking")).map((f) => fs.readFileSync(path.resolve(__dirname, "../lib/marking", f), "utf8")).join("\n");
    expect(marking).not.toMatch(/retired_at/); // marking, finishing and review are never filtered
  });
});
