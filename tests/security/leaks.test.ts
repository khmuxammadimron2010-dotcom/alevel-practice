// RED TEAM, item 3 (and the "answer oracle"): can a student SEE the marking scheme, awarded points, review reasons or
// the correct option? Looked at in: the rendered test page and results page (text AND server-component props),
// JSON/API routes, the picture route, error messages, and multiple choice.
// Under test: lib/student/*, app/test/**, app/api/**, app/actions/attempts.ts. Real auth, in-memory database.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("../helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./env")).headersModule());
vi.mock("next/navigation", async () => (await import("./env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { QUESTION_PICTURE, SCHEME_PICTURE, SECRETS, SECRET_PATTERN, flattenKeys, flattenTree, loginAs, outcome, resetRequest, seedWorld, type World } from "./env";
import { finishAttemptAction, saveAnswerAction, startTestAction } from "@/app/actions/attempts";
import { GET as statusRoute } from "@/app/api/attempts/[id]/status/route";
import { GET as pictureRoute } from "@/app/api/question-images/[id]/route";
import { GET as healthRoute } from "@/app/api/health/route";
import TestPage from "@/app/test/[attemptId]/page";
import ResultsPage from "@/app/test/[attemptId]/results/page";
import DashboardPage from "@/app/dashboard/page";
import HistoryPage from "@/app/history/page";
import { saveMark } from "@/lib/marking/queue";
import { getResultsForUser, getTestForUser } from "@/lib/student/attempts";

let w: World;
let attemptId: number;
const params = (id: string | number) => ({ params: Promise.resolve({ attemptId: String(id) }), searchParams: Promise.resolve({}) });

async function start(userId: number, topicId = w.topicId): Promise<number> {
  loginAs(userId);
  const f = new FormData();
  f.set("topic_id", String(topicId));
  f.set("level", "AS");
  const r = await outcome(() => startTestAction(f));
  if (r.kind !== "redirect") throw new Error(JSON.stringify(r));
  return Number(/\/test\/(\d+)/.exec(r.to)![1]);
}

/** Words that must never be the NAME of a property sent to a student. */
const FORBIDDEN_KEY = /correct|accepted|scheme|awarded|review_?reason|reviewReason|original|overrid/i;

beforeAll(async () => {
  w = await seedWorld();
  attemptId = await start(w.alice);
}, 60_000);
beforeEach(() => resetRequest());

describe("3a. BEFORE Finish: the test page", () => {
  it("shows no scheme text, accepted answers or correct option, in text or in props", async () => {
    loginAs(w.alice);
    const tree = await TestPage(params(attemptId));
    const text = flattenTree(tree);
    expect(text).toContain("Explain why computers use binary."); // control: the page really rendered the questions
    expect(text).not.toMatch(SECRET_PATTERN);
    expect(flattenKeys(tree).filter((k) => FORBIDDEN_KEY.test(k))).toEqual([]);
  });

  it("the data loader hands the page only question text, options and her own answer (exact key list)", async () => {
    const data = await getTestForUser(attemptId, w.alice);
    expect(Object.keys(data!.questions[0]).sort()).toEqual(["answer", "blankCount", "id", "imageUrl", "items", "maxMarks", "options", "sent", "text", "type"]);
    // replacedCount = how many of HER OWN test's questions were replaced since she started (drives the "Start again" box).
    expect(Object.keys(data!.attempt).sort()).toEqual(["id", "level", "nextTier", "replacedCount", "status", "subject", "topic"]);
  });

  it("the multiple choice question reaches the page as a plain list of options: no index of the right one, no flags", async () => {
    const data = await getTestForUser(attemptId, w.alice);
    const mcq = data!.questions.find((q) => q.type === "mcq")!;
    expect(mcq.options).toEqual(["Binary", "Denary", SECRETS.mcqCorrectText, "Octal"]);
    expect(Object.keys(mcq)).not.toEqual(expect.arrayContaining(["correct_option", "correctOption", "correct"]));
  });
});

describe("3b. AFTER Finish: the results page (long, short, picture and multiple choice questions)", () => {
  beforeAll(async () => {
    loginAs(w.alice);
    await saveAnswerAction(attemptId, w.q.long, "Computers use binary because transistors have two states.", 1);
    await saveAnswerAction(attemptId, w.q.short, "8", 2);
    await saveAnswerAction(attemptId, w.q.mcq, "1", 3); // a WRONG option on purpose
    await saveAnswerAction(attemptId, w.q.pic, "A picture-question answer", 4);
    expect(await finishAttemptAction(attemptId)).toEqual({ ok: true, path: `/test/${attemptId}/results` });
    // The AI marks the written answers. The marker's reply carries teacher-only text: scheme points and a review reason.
    for (const q of [w.q.long, w.q.pic]) {
      const id = (await w.rows("SELECT id FROM answers WHERE attempt_id = $1 AND question_id = $2", [attemptId, q]))[0].id as number;
      await saveMark(id, { mark: 2, awardedPoints: [SECRETS.point, SECRETS.point2], feedback: "Good start, but think about why two states matter.", needsReview: true, reviewReason: SECRETS.reason });
    }
    await w.rows("UPDATE answers SET original_feedback = $2, original_mark = 3, original_marked_by = 'ai' WHERE attempt_id = $1", [attemptId, SECRETS.originalFeedback]);
    await w.rows("UPDATE attempts SET status = 'done', total_mark = 4, max_total = 8, done_at = now() WHERE id = $1", [attemptId]);
  });

  it("the finished results page contains none of the teacher-only text, and no scheme-shaped property", async () => {
    loginAs(w.alice);
    const tree = await ResultsPage(params(attemptId));
    const text = flattenTree(tree);
    expect(text).toContain("Good start, but think about why two states matter."); // control: feedback IS meant to be shown
    expect(text).toContain("Your score");
    expect(text).not.toMatch(SECRET_PATTERN);
    expect(flattenKeys(tree).filter((k) => FORBIDDEN_KEY.test(k))).toEqual([]);
  });

  it("the results loader returns an exact list of safe columns", async () => {
    const data = await getResultsForUser(attemptId, w.alice);
    expect(Object.keys(data!.rows[0]).sort()).toEqual(["answer", "blankCount", "feedback", "items", "imageUrl", "markedBy", "mark", "maxMarks", "needsReview", "options", "questionId", "text", "type"].sort());
    expect(JSON.stringify(data)).not.toMatch(SECRET_PATTERN);
  });

  it("the multiple choice result says right or wrong (the mark) but never names the correct option", async () => {
    const data = await getResultsForUser(attemptId, w.alice);
    const mcq = data!.rows.find((r) => r.type === "mcq")!;
    expect(mcq.mark).toBe(0); // she chose option 1 (wrong)
    expect(mcq.feedback).toBeNull();
    const text = flattenTree(await (async () => { loginAs(w.alice); return ResultsPage(params(attemptId)); })());
    expect(text).not.toMatch(/correct answer|the answer was|right answer|should have/i);
  });

  it("the dashboard and history pages show no scheme, review or original-mark data", async () => {
    loginAs(w.alice);
    for (const page of [DashboardPage, HistoryPage]) {
      const tree = await (page as () => Promise<unknown>)();
      expect(flattenTree(tree)).not.toMatch(SECRET_PATTERN);
      expect(flattenKeys(tree).filter((k) => FORBIDDEN_KEY.test(k))).toEqual([]);
    }
  });
});

describe("3c. JSON, API responses and the picture route", () => {
  it("the status route returns just { status }", async () => {
    loginAs(w.alice);
    const res = await statusRoute(new Request("http://x"), { params: Promise.resolve({ id: String(attemptId) }) });
    expect(await res.json()).toEqual({ status: "done" });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("the picture route serves the QUESTION picture and never the official mark-scheme picture", async () => {
    loginAs(w.alice);
    const res = await pictureRoute(new Request("http://x"), { params: Promise.resolve({ id: String(w.q.pic) }) });
    expect(res.status).toBe(200);
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.equals(QUESTION_PICTURE)).toBe(true);
    expect(bytes.equals(SCHEME_PICTURE)).toBe(false);
    expect(res.headers.get("cache-control")).toMatch(/^private/); // a shared proxy must not keep it for logged-out visitors
  });

  it("picture ids for questions without a picture, and odd ids, give the same plain 404 (no hints)", async () => {
    loginAs(w.alice);
    const get = async (id: string) => {
      const r = await pictureRoute(new Request("http://x"), { params: Promise.resolve({ id }) });
      return { status: r.status, body: await r.text() };
    };
    const none = await get(String(w.q.long));
    expect(none).toEqual({ status: 404, body: "Not found." });
    for (const odd of ["abc", "-1", "0", "1.5", "1e2", "99999999", `${w.q.pic} OR 1=1`, "NaN"]) expect(await get(odd), odd).toEqual(none);
  });

  it("there is NO route that serves the scheme picture to a student (every route file was checked)", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const routeFiles = Object.keys(import.meta.glob("../../app/**/route.ts")).map((f) => path.resolve(__dirname, f));
    expect(routeFiles.length).toBeGreaterThanOrEqual(4);
    for (const file of routeFiles) {
      const src = fs.readFileSync(file, "utf8");
      if (/mark_schemes|schemeImage|scheme_image/.test(src)) expect(src, `${file} touches the scheme`).toMatch(/requireAdmin\(\)/);
    }
  });

  it("the public health route reveals only ok + one status word", async () => {
    resetRequest(); // logged out
    const res = await healthRoute();
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["marking", "ok"]);
    expect(["off", "idle", "working", "paused", "stopped"]).toContain(body.marking);
  });
});

describe("3d. error messages", () => {
  it("failing server actions (bad ids, bad numbers, huge numbers, wrong types) never put SQL, stack traces or scheme text in what comes back", async () => {
    loginAs(w.alice);
    const calls: Promise<unknown>[] = [
      saveAnswerAction(attemptId, w.q.long, "x", 1e30), // a number far too big for the database column
      saveAnswerAction(attemptId, w.q.long, "x", -1e30),
      saveAnswerAction(attemptId, w.q.long, "x", Number.NaN),
      saveAnswerAction(attemptId, w.q.long, "x".repeat(20_001), 1),
      saveAnswerAction(attemptId, w.q.short, "y".repeat(501), 1),
      saveAnswerAction(attemptId, w.q.mcq, "99", 1),
      saveAnswerAction(attemptId, w.q.mcq, "abc", 1),
      saveAnswerAction(attemptId, w.q.long, "\u0000nul byte", 1),
      saveAnswerAction("x" as unknown as number, w.q.long, "x", 1),
      saveAnswerAction(attemptId, w.q.long, { not: "text" } as unknown as string, 1),
    ];
    const settled = await Promise.allSettled(calls);
    for (const s of settled) {
      const shown = s.status === "fulfilled" ? JSON.stringify(s.value) : String((s.reason as Error)?.message ?? s.reason);
      expect(shown).not.toMatch(SECRET_PATTERN);
      expect(shown).not.toMatch(/SELECT |INSERT |UPDATE |FROM answers|at \w+ \(|node_modules|\/Users\//);
    }
  });

  it("a finished attempt's second Finish says only 'ok' (it does not echo scores or marks)", async () => {
    loginAs(w.alice);
    expect(await finishAttemptAction(attemptId)).toEqual({ ok: true, path: `/test/${attemptId}/results` });
  });
});

describe("3e. answer oracle: learning the right answer by retaking the test", () => {
  const tryStart = async (userId: number) => {
    loginAs(userId);
    const f = new FormData();
    f.set("topic_id", String(w.topicId));
    f.set("level", "AS");
    const r = await outcome(() => startTestAction(f));
    if (r.kind !== "redirect") return null;
    return /\/test\/(\d+)/.exec(r.to)?.[1] ? Number(/\/test\/(\d+)/.exec(r.to)![1]) : null;
  };

  it("a student cannot find the correct multiple choice option by retaking the same test and trying each option", async () => {
    let learned: number | null = null;
    for (let option = 0; option < 4 && learned === null; option++) {
      const id = await tryStart(w.bob);
      if (id === null) break;
      await saveAnswerAction(id, w.q.mcq, String(option), 1);
      await finishAttemptAction(id);
      const row = (await w.rows("SELECT mark FROM answers WHERE attempt_id = $1 AND question_id = $2", [id, w.q.mcq]))[0];
      if (row.mark === 1) learned = option;
    }
    expect(learned, "she learned the correct option by trial and error").toBeNull();
  });

  it("a student cannot guess a short answer's accepted wording without limit (cooldown on retakes)", async () => {
    let tries = 0;
    for (let i = 0; i < 12; i++) {
      const id = await tryStart(w.bob);
      if (id === null) break;
      await saveAnswerAction(id, w.q.short, `guess ${i}`, 1);
      const r = await finishAttemptAction(id);
      if (r.ok) tries++;
    }
    expect(tries, "12 guesses in a row were all accepted").toBeLessThan(12);
  });
});
