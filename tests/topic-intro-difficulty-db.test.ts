// Topic explanation page + easy-first tests with "add the next questions". In-memory Postgres only.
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
import { addMoreQuestionsAction, startTestAction } from "@/app/actions/attempts";
import { addMoreQuestions, getTestForUser, startOrResumeAttempt } from "@/lib/student/attempts";
import { getTopicIntro, introParagraphs } from "@/lib/student/topic-intro";
import { saveTopicIntro } from "@/lib/admin/subjects";

let db: Awaited<ReturnType<typeof memoryDb>>;
const one = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows[0];
const ids = { a: 0, b: 0, topic: 0, plain: 0 };

async function q(topicId: number, text: string, marks: number, difficulty: number | null = null) {
  const r = await one("INSERT INTO questions (topic_id, level, type, text, max_marks, difficulty) VALUES ($1,'AS','long',$2,$3,$4) RETURNING id", [topicId, text, marks, difficulty]);
  await one("INSERT INTO mark_schemes (question_id, points) VALUES ($1, '[\"p\"]'::jsonb) RETURNING question_id", [r.id]);
  return r.id as number;
}
const form = (o: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(o)) fd.set(k, v);
  return fd;
};
const redirectOf = async (fn: () => Promise<void>) => {
  try {
    await fn();
    return "no redirect";
  } catch (e) {
    return (e as Error).message;
  }
};

beforeAll(async () => {
  db = await memoryDb();
  const cls = (await one("INSERT INTO classes (name) VALUES ('10A') RETURNING id")).id as number;
  ids.a = (await one("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('a@x.test','A','x','student',$1) RETURNING id", [cls])).id as number;
  ids.b = (await one("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('b@x.test','B','x','student',$1) RETURNING id", [cls])).id as number;
  const subj = (await one("INSERT INTO subjects (name) VALUES ('Biology') RETURNING id")).id as number;
  ids.topic = (await one("INSERT INTO topics (subject_id, name) VALUES ($1,'Enzymes') RETURNING id", [subj])).id as number;
  ids.plain = (await one("INSERT INTO topics (subject_id, name) VALUES ($1,'Cells') RETURNING id", [subj])).id as number;
  await q(ids.topic, "easy 1", 1);
  await q(ids.topic, "easy 2", 2);
  await q(ids.topic, "medium 1", 3);
  await q(ids.topic, "hard 1", 6);
  await q(ids.topic, "forced hard", 1, 3);
  await q(ids.plain, "only long", 6);
});

describe("topic explanation", () => {
  it("is shown before the questions, only once the topic has one, and not again with an open test", async () => {
    auth.user = { id: ids.a, role: "student" };
    const fd = () => form({ topic_id: String(ids.topic), subject_id: "1", level: "AS" });
    expect(await redirectOf(() => startTestAction(fd()))).toMatch(/^NEXT_REDIRECT:\/test\//); // no explanation yet: straight in
    await one("DELETE FROM attempts WHERE user_id = $1 RETURNING id", [ids.a]);

    expect(await saveTopicIntro(ids.topic, "Enzymes speed up reactions.\r\n\r\nThey are proteins.")).toBe(true);
    expect(await redirectOf(() => startTestAction(fd()))).toBe(`NEXT_REDIRECT:/subjects/1/intro/${ids.topic}?level=AS`);
    const seen = form({ topic_id: String(ids.topic), subject_id: "1", level: "AS", seen: "1" });
    expect(await redirectOf(() => startTestAction(seen))).toMatch(/^NEXT_REDIRECT:\/test\//);
    // now an open test exists: pressing Start again resumes it, no explanation
    expect(await redirectOf(() => startTestAction(fd()))).toMatch(/^NEXT_REDIRECT:\/test\/\d+\?resumed=1/);

    const info = await getTopicIntro(ids.topic, ids.a);
    expect(info?.hasOpenTest).toBe(true);
    expect(introParagraphs(info!.intro!)).toEqual(["Enzymes speed up reactions.", "They are proteins."]);
    expect(await getTopicIntro(999999, ids.a)).toBeNull();
    expect(await saveTopicIntro(999999, "x")).toBe(false);
    await saveTopicIntro(ids.topic, "   ");
    expect((await getTopicIntro(ids.topic, ids.b))?.intro).toBeNull();
  });
});

describe("easy first, then more", () => {
  it("starts with the easy questions only, then adds medium, then harder; nothing twice", async () => {
    await one("DELETE FROM attempts WHERE user_id = $1 RETURNING id", [ids.b]);
    const s = await startOrResumeAttempt(ids.b, ids.topic, "AS");
    if (!s.ok) throw new Error("start");
    let t = await getTestForUser(s.attemptId, ids.b);
    expect(t!.questions.map((x) => x.text)).toEqual(["easy 1", "easy 2"]);
    expect(t!.attempt.nextTier).toBe(2);

    expect(await addMoreQuestions(ids.b, s.attemptId)).toBe(1);
    t = await getTestForUser(s.attemptId, ids.b);
    expect(t!.questions.map((x) => x.text)).toEqual(["easy 1", "easy 2", "medium 1"]);
    expect(t!.attempt.nextTier).toBe(3);

    expect(await addMoreQuestions(ids.b, s.attemptId)).toBe(2); // "hard 1" + the one marked difficulty 3
    t = await getTestForUser(s.attemptId, ids.b);
    expect(t!.questions).toHaveLength(5);
    expect(t!.attempt.nextTier).toBeNull();
    expect(await addMoreQuestions(ids.b, s.attemptId)).toBe(0);
  });

  it("only works on the student's own unfinished test", async () => {
    const mine = await one("SELECT id FROM attempts WHERE user_id = $1", [ids.b]);
    expect(await addMoreQuestions(ids.a, mine.id as number)).toBe(0);
    await one("UPDATE attempts SET status = 'queued' WHERE id = $1 RETURNING id", [mine.id]);
    expect(await addMoreQuestions(ids.b, mine.id as number)).toBe(0);
    auth.user = { id: ids.b, role: "student" };
    expect(await redirectOf(() => addMoreQuestionsAction(form({ attempt_id: "abc" })))).toBe("NEXT_REDIRECT:/dashboard");
    expect(await redirectOf(() => addMoreQuestionsAction(form({ attempt_id: String(mine.id) })))).toBe(`NEXT_REDIRECT:/test/${mine.id}?more=1`);
  });

  it("a topic whose questions are all hard still starts with them (the lowest step present)", async () => {
    const s = await startOrResumeAttempt(ids.a, ids.plain, "AS");
    if (!s.ok) throw new Error("start");
    const t = await getTestForUser(s.attemptId, ids.a);
    expect(t!.questions).toHaveLength(1);
    expect(t!.attempt.nextTier).toBeNull();
  });
});
