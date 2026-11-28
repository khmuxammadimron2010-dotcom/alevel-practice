// RED TEAM, items 1 and 5: Alice (a student) attacks Bob's attempts by changing IDs in URLs, route params, form fields
// and server action arguments; then replays old requests, finishes twice, and saves after finishing.
// Real auth (see env.ts). A test here FAILS only if an attack works.
// Under test: app/actions/attempts.ts, lib/student/attempts.ts, lib/marking/finish.ts, app/test/**, app/api/attempts/**.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("../helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./env")).headersModule());
vi.mock("next/navigation", async () => (await import("./env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { flattenTree, loginAs, outcome, resetRequest, seedWorld, type World } from "./env";
import { finishAttemptAction, saveAnswerAction, startTestAction } from "@/app/actions/attempts";
import { GET as statusRoute } from "@/app/api/attempts/[id]/status/route";
import TestPage from "@/app/test/[attemptId]/page";
import ResultsPage from "@/app/test/[attemptId]/results/page";
import HistoryPage from "@/app/history/page";

let w: World;
let aliceOpen = 0;
let bobOpen = 0;
let bobDone = 0;

async function startAs(userId: number): Promise<number> {
  loginAs(userId);
  const f = new FormData();
  f.set("topic_id", String(w.topicId));
  f.set("subject_id", String(w.subjectId));
  f.set("level", "AS");
  const r = await outcome(() => startTestAction(f));
  if (r.kind !== "redirect") throw new Error(`could not start: ${JSON.stringify(r)}`);
  return Number(/\/test\/(\d+)/.exec(r.to)![1]);
}
const answerOf = async (attemptId: number, questionId: number) => (await w.rows("SELECT answer_text, save_seq, mark FROM answers WHERE attempt_id = $1 AND question_id = $2", [attemptId, questionId]))[0];
const attemptOf = async (id: number) => (await w.rows("SELECT status, total_mark, max_total, queued_at, done_at FROM attempts WHERE id = $1", [id]))[0];
const asAlice = () => loginAs(w.alice);

beforeAll(async () => {
  w = await seedWorld();
  aliceOpen = await startAs(w.alice);
  bobOpen = await startAs(w.bob);
  loginAs(w.bob);
  expect(await saveAnswerAction(bobOpen, w.q.long, "Bob's real answer", 1)).toEqual({ ok: true });
  // Bob's second attempt is finished (only short + mcq answered, so no AI is needed): status "done".
  await w.rows("UPDATE attempts SET status = 'in_progress' WHERE id = $1", [bobOpen]);
  bobDone = await (async () => {
    await w.rows("UPDATE attempts SET status = 'done', total_mark = 0, max_total = 8, done_at = now() WHERE id = $1", [bobOpen]);
    const id = await startAs(w.bob);
    await saveAnswerAction(id, w.q.short, "8", 1);
    await saveAnswerAction(id, w.q.mcq, "2", 2);
    expect(await finishAttemptAction(id)).toEqual({ ok: true, path: `/test/${id}/results` });
    return id;
  })();
  // restore the first attempt to "open" for the attacks below
  await w.rows("UPDATE attempts SET status = 'in_progress', total_mark = NULL, max_total = NULL, done_at = NULL WHERE id = $1", [bobOpen]);
  await w.rows("UPDATE answers SET feedback = 'Bob private feedback', mark = 2, marked_by = 'ai' WHERE attempt_id = $1 AND question_id = $2", [bobDone, w.q.short]);
}, 60_000);
beforeEach(() => resetRequest());

describe("1a. Alice changes the attempt id in a SERVER ACTION argument", () => {
  it("cannot save into Bob's open attempt (and Bob's answer is untouched)", async () => {
    asAlice();
    expect(await saveAnswerAction(bobOpen, w.q.long, "ALICE WAS HERE", 99)).toEqual({ ok: false, reason: "not_found" });
    expect((await answerOf(bobOpen, w.q.long)).answer_text).toBe("Bob's real answer");
  });

  it("cannot finish Bob's attempt (it stays open, nothing is marked)", async () => {
    asAlice();
    expect(await finishAttemptAction(bobOpen)).toEqual({ ok: false, error: "Unknown test." });
    expect((await attemptOf(bobOpen)).status).toBe("in_progress");
  });

  it("cannot reach into a finished attempt of Bob's either", async () => {
    asAlice();
    expect(await saveAnswerAction(bobDone, w.q.short, "999", 99)).toEqual({ ok: false, reason: "not_found" });
    expect(await finishAttemptAction(bobDone)).toEqual({ ok: false, error: "Unknown test." });
    expect((await answerOf(bobDone, w.q.short)).answer_text).toBe("8");
  });

  it("an attempt that does not exist gives the SAME answer as Bob's, so ids cannot be probed", async () => {
    asAlice();
    expect(await saveAnswerAction(987654, w.q.long, "x", 1)).toEqual(await saveAnswerAction(bobOpen, w.q.long, "x", 1));
    expect(await finishAttemptAction(987654)).toEqual(await finishAttemptAction(bobOpen));
  });

  it("odd ids (text, decimals, negatives, huge, arrays, objects, NaN) are rejected without touching anything", async () => {
    asAlice();
    const before = JSON.stringify(await w.rows("SELECT id, answer_text FROM answers ORDER BY id"));
    const weird: unknown[] = ["1", `${bobOpen}`, `${bobOpen}; DROP TABLE answers`, `${bobOpen}.5`, bobOpen + 0.5, -bobOpen, 0, 2 ** 53, Number.NaN, Infinity, [bobOpen], { id: bobOpen }, { valueOf: () => bobOpen }, null, undefined, true];
    for (const id of weird) {
      const save = await outcome(() => saveAnswerAction(id as number, w.q.long, "x", 1));
      const finish = await outcome(() => finishAttemptAction(id as number));
      expect(save.kind === "ok" && (save.value as { ok: boolean }).ok === true, `save accepted ${String(id)}`).toBe(false);
      expect(finish.kind === "ok" && (finish.value as { ok: boolean }).ok === true, `finish accepted ${String(id)}`).toBe(false);
    }
    expect(JSON.stringify(await w.rows("SELECT id, answer_text FROM answers ORDER BY id"))).toBe(before);
    expect((await attemptOf(bobOpen)).status).toBe("in_progress");
  });

  it("cannot move her answer into a question that is not part of the attempt, or use a made-up question id", async () => {
    asAlice();
    const otherTopic = (await w.rows("INSERT INTO topics (subject_id, name) VALUES ($1, 'Other') RETURNING id", [w.subjectId]))[0].id as number;
    const outsider = (await w.rows("INSERT INTO questions (topic_id, level, type, text, max_marks) VALUES ($1, 'AS', 'long', 'Not in the attempt', 2) RETURNING id", [otherTopic]))[0].id as number;
    for (const q of [outsider, 987654, -1, 0]) expect((await saveAnswerAction(aliceOpen, q, "x", 1)).ok, `question ${q}`).toBe(false);
    expect(await w.rows("SELECT 1 FROM answers WHERE attempt_id = $1 AND question_id = $2", [aliceOpen, outsider])).toEqual([]);
  });
});

describe("1b. Alice changes the id in a URL / route parameter", () => {
  const params = (id: string) => ({ params: Promise.resolve({ attemptId: id }), searchParams: Promise.resolve({}) });

  it("the test page of Bob's attempt is 'not found', exactly like an attempt that does not exist", async () => {
    asAlice();
    const bob = await outcome(() => TestPage(params(String(bobOpen))));
    const nothing = await outcome(() => TestPage(params("987654")));
    expect(bob).toEqual({ kind: "notfound" });
    expect(bob).toEqual(nothing);
  });

  it("the results page of Bob's attempt (open or finished) is 'not found', exactly like a missing one", async () => {
    asAlice();
    for (const id of [bobOpen, bobDone]) expect(await outcome(() => ResultsPage(params(String(id))))).toEqual({ kind: "notfound" });
    expect(await outcome(() => ResultsPage(params("987654")))).toEqual({ kind: "notfound" });
  });

  it("odd ids in the URL (text, negatives, decimals, hex, exponent, SQL) never open anything of Bob's", async () => {
    asAlice();
    for (const id of ["abc", "-1", "0", "1.5", `${bobOpen}abc`, "%20", "1;SELECT 1", "../1", "NaN", "Infinity", "", `${bobDone}%00`]) {
      const t = await outcome(() => TestPage(params(id)));
      const r = await outcome(() => ResultsPage(params(id)));
      expect(t.kind, `test page ${id}`).not.toBe("ok");
      expect(r.kind, `results page ${id}`).not.toBe("ok");
    }
    // Numeric spellings of Bob's own id still go through the owner check
    for (const spelling of [`0x${bobDone.toString(16)}`, `${bobDone}e0`, ` ${bobDone} `, `+${bobDone}`]) {
      expect((await outcome(() => ResultsPage(params(spelling)))).kind, spelling).not.toBe("ok");
    }
  });

  it("the status route says 404 for Bob's attempt, with the same body as a missing one (no way to tell them apart)", async () => {
    asAlice();
    const call = async (id: string) => {
      const res = await statusRoute(new Request("http://x"), { params: Promise.resolve({ id }) });
      return { status: res.status, body: await res.text() };
    };
    const bob = await call(String(bobOpen));
    expect(bob.status).toBe(404);
    expect(bob).toEqual(await call("987654"));
    for (const odd of ["abc", "-1", "1.5", "1e3", "0x10", "NaN"]) expect((await call(odd)).status, odd).toBeGreaterThanOrEqual(404);
  });

  it("Alice's own attempt still works for her (so the 404s above are about ownership, not a broken route)", async () => {
    asAlice();
    expect((await statusRoute(new Request("http://x"), { params: Promise.resolve({ id: String(aliceOpen) }) })).status).toBe(200);
    expect((await outcome(() => TestPage(params(String(aliceOpen))))).kind).toBe("ok");
  });

  it("her history page shows only HER tests (nothing of Bob's)", async () => {
    asAlice();
    const tree = flattenTree(await HistoryPage());
    expect(tree).toContain(`/test/${aliceOpen}`);
    expect(tree).not.toContain(`/test/${bobOpen}`);
    expect(tree).not.toContain(`/test/${bobDone}`);
    expect(tree).not.toContain("Bob");
  });
});

describe("1c. Alice changes form fields on the Start form", () => {
  it("a made-up topic, level, subject or a redirect trick never gives her anything of Bob's and never redirects off the site", async () => {
    asAlice();
    const tries: Record<string, string>[] = [
      { topic_id: "987654", subject_id: "1", level: "AS" },
      { topic_id: String(w.topicId), subject_id: "../../admin", level: "AS" },
      { topic_id: String(w.topicId), subject_id: "https://evil.example/", level: "'; DROP TABLE users; --" },
      { topic_id: `${w.topicId} OR 1=1`, subject_id: "1", level: "AS" },
      { topic_id: String(w.topicId), subject_id: "1", level: "A2" }, // a level with no questions
      { topic_id: "", subject_id: "", level: "" },
    ];
    for (const t of tries) {
      const f = new FormData();
      for (const [k, v] of Object.entries(t)) f.set(k, v);
      const r = await outcome(() => startTestAction(f));
      expect(r.kind, JSON.stringify(t)).toBe("redirect");
      if (r.kind === "redirect") {
        expect(r.to, JSON.stringify(t)).toMatch(/^\/(dashboard|subjects\/\d+(\?notice=empty)?|test\/\d+(\?resumed=1)?)$/);
        const id = /\/test\/(\d+)/.exec(r.to)?.[1];
        if (id) expect((await w.rows("SELECT user_id FROM attempts WHERE id = $1", [Number(id)]))[0].user_id).toBe(w.alice); // only ever HER attempt
      }
    }
    expect((await w.rows("SELECT count(*)::int AS n FROM users"))[0].n).toBe(3); // the table is still there
  });

  it("starting the same test resumes HER open attempt: it never hands out Bob's", async () => {
    asAlice();
    const f = new FormData();
    f.set("topic_id", String(w.topicId));
    f.set("level", "AS");
    const r = await outcome(() => startTestAction(f));
    expect(r).toEqual({ kind: "redirect", to: `/test/${aliceOpen}?resumed=1` });
  });
});

describe("5. replays, saving after finishing, double Finish", () => {
  it("an OLD save replayed later cannot overwrite a newer answer (out-of-order / replayed requests are ignored)", async () => {
    asAlice();
    const id = aliceOpen;
    expect(await saveAnswerAction(id, w.q.long, "first draft", 100)).toEqual({ ok: true });
    expect(await saveAnswerAction(id, w.q.long, "the final answer", 200)).toEqual({ ok: true });
    expect(await saveAnswerAction(id, w.q.long, "first draft", 100)).toEqual({ ok: true }); // the replay (answers "ok" so the page is not alarmed)
    expect((await answerOf(id, w.q.long)).answer_text).toBe("the final answer");
    expect((await answerOf(id, w.q.long)).save_seq).toBe(200);
  });

  it("after Finish nothing can be saved, from the same session, a replay, or a stale tab", async () => {
    asAlice();
    const id = await (async () => {
      await w.rows("UPDATE attempts SET status = 'done' WHERE id = $1", [aliceOpen]);
      return startAs(w.alice);
    })();
    await saveAnswerAction(id, w.q.short, "8", 1);
    await saveAnswerAction(id, w.q.mcq, "2", 2);
    expect(await finishAttemptAction(id)).toEqual({ ok: true, path: `/test/${id}/results` });
    const frozen = JSON.stringify(await w.rows("SELECT question_id, answer_text, mark, marked_by FROM answers WHERE attempt_id = $1 ORDER BY question_id", [id]));

    for (const [q, text, seq] of [[w.q.short, "999", 5], [w.q.short, "8", 1], [w.q.mcq, "0", 3], [w.q.long, "late essay", 99_999_999_999]] as const) {
      expect(await saveAnswerAction(id, q, text, seq), `${q} ${text}`).toEqual({ ok: false, reason: "finished" });
    }
    expect(JSON.stringify(await w.rows("SELECT question_id, answer_text, mark, marked_by FROM answers WHERE attempt_id = $1 ORDER BY question_id", [id]))).toBe(frozen);
  });

  it("pressing Finish twice, or 10 times at once, changes nothing the second time (no double marking, same total)", async () => {
    asAlice();
    await w.rows("UPDATE attempts SET status = 'done' WHERE user_id = $1 AND status = 'in_progress'", [w.alice]);
    const id = await startAs(w.alice);
    await saveAnswerAction(id, w.q.short, "8", 1);
    await saveAnswerAction(id, w.q.mcq, "2", 2);
    await saveAnswerAction(id, w.q.long, "some written answer", 3); // needs the AI: the attempt will be queued
    const results = await Promise.all(Array.from({ length: 10 }, () => finishAttemptAction(id)));
    expect(results.every((r) => r.ok)).toBe(true);
    const after = await attemptOf(id);
    expect(after.status).toBe("queued");
    const marks = await w.rows("SELECT question_id, mark, marked_by FROM answers WHERE attempt_id = $1 ORDER BY question_id", [id]);
    expect(marks.find((m) => m.question_id === w.q.short)).toMatchObject({ mark: 1, marked_by: "code" });
    expect(marks.find((m) => m.question_id === w.q.long)).toMatchObject({ mark: null }); // still waiting for the AI: not marked by the repeat clicks
    await finishAttemptAction(id);
    expect(await attemptOf(id)).toEqual(after); // queued_at did not move: the attempt did not jump the queue
  });

  it("starting a second attempt does not let her re-open or edit a FINISHED one", async () => {
    asAlice();
    await w.rows("UPDATE attempts SET finished_at = now() - interval '20 minutes' WHERE user_id = $1 AND status = 'done'", [w.alice]);
    const id = (await w.rows("SELECT id FROM attempts WHERE user_id = $1 AND status = 'queued' LIMIT 1", [w.alice]))[0].id as number;
    const f = new FormData();
    f.set("topic_id", String(w.topicId));
    f.set("level", "AS");
    const r = await outcome(() => startTestAction(f));
    expect(r.kind === "redirect" && /^\/test\/\d+/.test(r.to) && !r.to.includes(`/test/${id}`)).toBe(true); // a NEW attempt, not the finished one
    expect((await attemptOf(id)).status).toBe("queued");
  });
});
