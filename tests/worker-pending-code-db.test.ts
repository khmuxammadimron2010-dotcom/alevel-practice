// A test finished while teachers checked everything has unmarked multiple-choice answers. When automatic marking is on,
// the worker marks those by code first and sends only the written answer to the AI. In-memory database; the AI is fake.
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());

import { memoryDb } from "./helpers/pglite";
import { createWorker } from "@/lib/marking/worker";

let db: Awaited<ReturnType<typeof memoryDb>>;
const one = async (sql: string, p: unknown[] = []) => (await db.run(sql, p)).rows[0];

describe("worker: leftovers from teacher-checking mode", () => {
  let attempt = 0;
  const aiSaw: string[] = [];
  beforeAll(async () => {
    db = await memoryDb();
    const cls = (await one("INSERT INTO classes (name) VALUES ('10A') RETURNING id")).id as number;
    const stu = (await one("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('s@x.test','S','x','student',$1) RETURNING id", [cls])).id as number;
    const subj = (await one("INSERT INTO subjects (name) VALUES ('Biology') RETURNING id")).id as number;
    const topic = (await one("INSERT INTO topics (subject_id, name) VALUES ($1,'T') RETURNING id", [subj])).id as number;
    const mcq = (await one("INSERT INTO questions (topic_id, level, type, text, options, max_marks) VALUES ($1,'AS','mcq','Pick',$2::jsonb,1) RETURNING id", [topic, JSON.stringify(["a", "b", "c"])])).id as number;
    await one("INSERT INTO mark_schemes (question_id, correct_option) VALUES ($1, 1) RETURNING question_id", [mcq]);
    const long = (await one("INSERT INTO questions (topic_id, level, type, text, max_marks) VALUES ($1,'AS','long','Explain',2) RETURNING id", [topic])).id as number;
    await one("INSERT INTO mark_schemes (question_id, points) VALUES ($1, '[\"p1\",\"p2\"]'::jsonb) RETURNING question_id", [long]);
    attempt = (await one("INSERT INTO attempts (user_id, subject_id, topic_id, status, finished_at, queued_at, max_total) VALUES ($1,$2,$3,'queued', now(), now(), 3) RETURNING id", [stu, subj, topic])).id as number;
    await one("INSERT INTO answers (attempt_id, question_id, answer_text) VALUES ($1,$2,'1') RETURNING id", [attempt, mcq]); // the right option
    await one("INSERT INTO answers (attempt_id, question_id, answer_text) VALUES ($1,$2,'my explanation') RETURNING id", [attempt, long]);
  });

  it("marks the multiple choice by code and asks the AI only about the written answer", async () => {
    const marker = {
      async mark(job: { questionText: string }) {
        aiSaw.push(job.questionText);
        return { raw: { awarded_points: ["p1", "p2"], mark: 2, feedback: "ok", needs_review: false, review_reason: "" }, usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    const w = createWorker({ marker, workerId: "w1", paceMs: 0, sleep: async () => {} });
    expect(await w.tick()).toBe("worked");
    expect(aiSaw).toHaveLength(1);
    expect(aiSaw[0]).toContain("Explain");
    const rows = (await db.run("SELECT marked_by, mark FROM answers WHERE attempt_id = $1 ORDER BY id", [attempt])).rows;
    expect(rows).toEqual([{ marked_by: "code", mark: 1 }, { marked_by: "ai", mark: 2 }]);
    expect((await one("SELECT status, total_mark FROM attempts WHERE id = $1", [attempt]))).toMatchObject({ status: "done", total_mark: 3 });
  });

  it("every AI mark waits for a teacher to confirm it (flagged), unless switched off", async () => {
    const { needsTeacherConfirm } = await import("@/lib/marking/worker");
    const ok = { mark: 2, awardedPoints: ["p"], feedback: "f", needsReview: false, reviewReason: null };
    process.env.AI_MARKS_NEED_TEACHER = "1";
    expect(needsTeacherConfirm(ok)).toMatchObject({ needsReview: true, reviewReason: expect.stringContaining("teacher should confirm") });
    expect(needsTeacherConfirm({ ...ok, needsReview: true, reviewReason: "unsure" }).reviewReason).toBe("unsure");
    process.env.AI_MARKS_NEED_TEACHER = "0";
    expect(needsTeacherConfirm(ok).needsReview).toBe(false);
  });
});
