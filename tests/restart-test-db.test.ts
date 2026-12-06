// "Start again with the new questions": an unfinished test that contains retired (replaced) questions can be thrown away
// and restarted with the questions in use now. Runs on the in-memory Postgres; the real database is never touched.
import { beforeAll, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ user: null as null | { id: number; role: "student" } }));
vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("@/lib/auth", () => ({
  getActiveUser: async () => auth.user,
  getCurrentUser: async () => auth.user,
  requireStudent: async () => {
    if (!auth.user) throw new Error("NEXT_REDIRECT:/login");
    return auth.user;
  },
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

import { memoryDb } from "./helpers/pglite";
import { restartTestAction } from "@/app/actions/attempts";
import { getTestForUser, restartAttemptWithNewQuestions, saveAnswer, startOrResumeAttempt } from "@/lib/student/attempts";
import { finishAttempt } from "@/lib/marking/finish";

let db: Awaited<ReturnType<typeof memoryDb>>;
const one = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows[0];
const ids = { student: 0, other: 0, cs: 0, topic: 0, empty: 0, pic: 0, pic2: 0, text: 0, lone: 0 };

async function addQuestion(topicId: number, text: string, picture: boolean): Promise<number> {
  const r = await one("INSERT INTO questions (topic_id, level, type, text, max_marks) VALUES ($1, 'AS', 'short', $2, 1) RETURNING id", [topicId, text]);
  if (picture) await one("UPDATE questions SET image_url = '/api/question-images/1?v=x' WHERE id = $1 RETURNING id", [r.id]);
  await one("INSERT INTO mark_schemes (question_id, accepted_answers) VALUES ($1, '[\"ok\"]'::jsonb) RETURNING question_id", [r.id]);
  return r.id as number;
}
const retire = (id: number) => one("UPDATE questions SET retired_at = now() WHERE id = $1 RETURNING id", [id]);
const action = async (attemptId: unknown) => {
  const fd = new FormData();
  fd.set("attempt_id", String(attemptId));
  try {
    await restartTestAction(fd);
    return "no redirect";
  } catch (e) {
    return (e as Error).message;
  }
};

beforeAll(async () => {
  db = await memoryDb();
  const cls = (await one("INSERT INTO classes (name) VALUES ('10A') RETURNING id")).id as number;
  ids.student = (await one("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('s@x.test','S','x','student',$1) RETURNING id", [cls])).id as number;
  ids.other = (await one("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('o@x.test','O','x','student',$1) RETURNING id", [cls])).id as number;
  ids.cs = (await one("INSERT INTO subjects (name) VALUES ('Computer Science') RETURNING id")).id as number;
  ids.topic = (await one("INSERT INTO topics (subject_id, name) VALUES ($1, '1.1 Data') RETURNING id", [ids.cs])).id as number;
  ids.empty = (await one("INSERT INTO topics (subject_id, name) VALUES ($1, '3.2 Logic') RETURNING id", [ids.cs])).id as number;
  ids.pic = await addQuestion(ids.topic, "Picture question one", true);
  ids.pic2 = await addQuestion(ids.topic, "Picture question two", true);
  ids.lone = await addQuestion(ids.empty, "Only question of 3.2", true);
});

describe("start again with the new questions", () => {
  it("an open test with no replaced questions shows no box and cannot be restarted", async () => {
    const s = await startOrResumeAttempt(ids.student, ids.topic, "AS");
    if (!s.ok) throw new Error("start failed");
    const t = await getTestForUser(s.attemptId, ids.student);
    expect(t?.attempt.replacedCount).toBe(0);
    expect(await restartAttemptWithNewQuestions(ids.student, s.attemptId)).toEqual({ ok: false, reason: "nothing_replaced" });
  });

  it("after the pictures are replaced: the old test counts them, and restarting gives a fresh test with only the text question", async () => {
    const open = await startOrResumeAttempt(ids.student, ids.topic, "AS");
    if (!open.ok) throw new Error("resume failed");
    await saveAnswer(ids.student, open.attemptId, ids.pic, "my old answer", 5);
    ids.text = await addQuestion(ids.topic, "Text version", false);
    await retire(ids.pic);
    await retire(ids.pic2);

    const before = await getTestForUser(open.attemptId, ids.student);
    expect(before?.attempt.replacedCount).toBe(2);
    // Resuming the topic still gives the SAME old test (the box on it is how the student gets out).
    expect(await startOrResumeAttempt(ids.student, ids.topic, "AS")).toEqual({ ok: true, attemptId: open.attemptId, resumed: true });

    // Someone else cannot restart (or even see) this student's test.
    expect(await restartAttemptWithNewQuestions(ids.other, open.attemptId)).toEqual({ ok: false, reason: "not_found" });
    auth.user = { id: ids.other, role: "student" };
    expect(await action(open.attemptId)).toBe("NEXT_REDIRECT:/dashboard");
    expect(await getTestForUser(open.attemptId, ids.student)).not.toBeNull();

    auth.user = { id: ids.student, role: "student" };
    const msg = await action(open.attemptId);
    const m = /^NEXT_REDIRECT:\/test\/(\d+)\?restarted=1$/.exec(msg);
    expect(m, msg).not.toBeNull();
    const fresh = Number(m![1]);
    expect(fresh).not.toBe(open.attemptId);
    expect(await getTestForUser(open.attemptId, ids.student)).toBeNull(); // the old unfinished test is gone
    expect((await one("SELECT count(*)::int AS n FROM answers WHERE attempt_id = $1", [open.attemptId])).n).toBe(0);
    const t = await getTestForUser(fresh, ids.student);
    expect(t?.questions.map((q) => q.id)).toEqual([ids.text]);
    expect(t?.questions[0].imageUrl).toBeNull();
    expect(t?.attempt.replacedCount).toBe(0);
  });

  it("a finished test is never thrown away", async () => {
    const s = await startOrResumeAttempt(ids.student, ids.topic, "AS");
    if (!s.ok) throw new Error("start failed");
    await finishAttempt(s.attemptId, ids.student);
    await retire(ids.text);
    expect(await restartAttemptWithNewQuestions(ids.student, s.attemptId)).toEqual({ ok: false, reason: "not_found" });
    expect(await getTestForUser(s.attemptId, ids.student)).not.toBeNull();
    await one("UPDATE questions SET retired_at = NULL WHERE id = $1 RETURNING id", [ids.text]);
  });

  it("nothing is removed when the topic would have no questions left", async () => {
    const s = await startOrResumeAttempt(ids.student, ids.empty, "AS");
    if (!s.ok) throw new Error("start failed");
    await retire(ids.lone);
    expect(await restartAttemptWithNewQuestions(ids.student, s.attemptId)).toEqual({ ok: false, reason: "empty", subjectId: ids.cs });
    expect(await getTestForUser(s.attemptId, ids.student)).not.toBeNull();
  });

  it("junk ids are refused without an error", async () => {
    auth.user = { id: ids.student, role: "student" };
    for (const bad of ["abc", "-1", "0", "1.5", "99999999999"]) expect(await action(bad)).toBe("NEXT_REDIRECT:/dashboard");
    expect(await action(987654)).toBe("NEXT_REDIRECT:/dashboard");
  });
});
