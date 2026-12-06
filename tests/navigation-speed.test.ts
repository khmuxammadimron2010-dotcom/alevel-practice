// Page-to-page speed. With a remote database (Neon) the slow part of a page is NOT the SQL, it is the number of
// times the server has to WAIT for the database one after another (each wait is a network round trip, often
// 100-500 ms). This test counts, for every main page, the database queries and the "waves" (queries that
// really had to wait for the one before; queries sent together with Promise.all are one wave).
//
// It runs the REAL pages, the REAL session check and the REAL query code on an in-memory Postgres
// (tests/helpers/pglite.ts); the real database is never touched. If someone adds a query that waits for another
// one, a limit below fails and says which page.
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => {
  process.env.SESSION_SECRET = "s".repeat(48); // a throw-away secret, only for this test
  return { cookie: "" };
});
// The meter: how many queries, and how many "waves". A query that STARTS while nothing else is running starts a new wave.
const meter = vi.hoisted(() => ({ queries: 0, waves: 0, active: 0, transactions: 0 }));

vi.mock("@/lib/db", async () => {
  const real = await (await import("./helpers/pglite")).createMemoryDbModule();
  return {
    ...real,
    query: async (text: string, params: unknown[] = []) => {
      if (meter.active === 0) meter.waves++;
      meter.active++;
      meter.queries++;
      try {
        return await real.query(text, params);
      } finally {
        meter.active--;
      }
    },
    withTransaction: (fn: Parameters<typeof real.withTransaction>[0]) => {
      meter.transactions++;
      return real.withTransaction(fn);
    },
  };
});
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "session" && jar.cookie ? { name, value: jar.cookie } : undefined),
    set: () => undefined, // login sets the session cookie; nothing to keep here
    delete: () => undefined,
  }),
  headers: async () => new Headers({ "x-forwarded-for": "10.0.0.1" }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
// React's cache() shares a result inside ONE page request. Here there is no request, so the layout's session lookup
// is counted separately below (the page and the layout share one lookup in the real site).
vi.mock("react", async (importOriginal) => ({ ...(await importOriginal<typeof import("react")>()), cache: <T,>(fn: T) => fn }));

import { memoryDb } from "./helpers/pglite";
import { testAdmin } from "./helpers/test-admin";
import { createSessionToken } from "@/lib/session-token";
import { loginAction } from "@/app/actions/auth";
import { hashPassword } from "@/lib/password";
import DashboardPage from "@/app/dashboard/page";
import HistoryPage from "@/app/history/page";
import SubjectPage from "@/app/subjects/[id]/page";
import TestPage from "@/app/test/[attemptId]/page";
import ResultsPage from "@/app/test/[attemptId]/results/page";
import { importQuestions } from "@/lib/admin/questions";
import { parseQuestionCsv } from "@/lib/admin/question-validation";
import { createSubject } from "@/lib/admin/subjects";
import { getAttemptForReview } from "@/lib/admin/review";
import { listQuestions } from "@/lib/admin/questions";
import { getTeacherHome } from "@/lib/admin/teachers";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { finishAttempt } from "@/lib/marking/finish";
import { getSubjectWithTopics } from "@/lib/student/catalog";
import { getResultsForUser, getTestForUser, startOrResumeAttempt } from "@/lib/student/attempts";

let db: Awaited<ReturnType<typeof memoryDb>>;
let studentId = 0;
let otherStudentId = 0;
let physicsId = 0;
let motionId = 0;
let openAttemptId = 0;
let doneAttemptId = 0;
const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;

/** Run something and report how many queries and waves it used. */
async function measure(fn: () => Promise<unknown>): Promise<{ queries: number; waves: number }> {
  meter.queries = 0;
  meter.waves = 0;
  meter.transactions = 0;
  await fn();
  return { queries: meter.queries, waves: meter.waves };
}

const logIn = (id: number, version = 0) => void (jar.cookie = createSessionToken(id, version, process.env.SESSION_SECRET!));

beforeAll(async () => {
  db = await memoryDb();
  const classId = (await rows("INSERT INTO classes (name) VALUES ('Year 12A') RETURNING id"))[0].id as number;
  studentId = (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('a@x.com', 'Ann', 'x', 'student', $1) RETURNING id", [classId]))[0].id as number;
  otherStudentId = (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('b@x.com', 'Bob', 'x', 'student', $1) RETURNING id", [classId]))[0].id as number;
  await createSubject("Physics");
  physicsId = (await rows("SELECT id FROM subjects WHERE name = 'Physics'"))[0].id as number;
  const csv = [
    "topic,level,type,question,max_marks,marking_scheme,options,correct_answer",
    'Motion,AS,long,Define velocity.,3,"rate of change of displacement",,',
    'Motion,AS,mcq,Which quantity is a scalar?,1,,"Velocity\nDisplacement\nSpeed\nAcceleration",C',
    'Forces,A2,short,State the SI unit of force.,1,,,newton',
  ].join("\n");
  const parsed = parseQuestionCsv(csv, "Physics");
  expect(parsed.errors).toEqual([]);
  await importQuestions(physicsId, parsed.questions, await testAdmin());
  motionId = (await rows("SELECT id FROM topics WHERE name = 'Motion'"))[0].id as number;

  // One finished test and one open test for Ann.
  const done = await startOrResumeAttempt(studentId, motionId, "AS");
  if (!done.ok) throw new Error("setup failed");
  await finishAttempt(done.attemptId, studentId);
  doneAttemptId = done.attemptId;
  await rows("UPDATE attempts SET finished_at = now() - interval '1 hour' WHERE id = $1", [doneAttemptId]);
  const open = await startOrResumeAttempt(studentId, motionId, null);
  if (!open.ok) throw new Error("setup failed");
  openAttemptId = open.attemptId;

  // In the real site the root layout reads the site settings first on every request (kept in memory for 60 s), so a page
  // that also reads them (for avatars) costs NO query. Warm that memory copy here so the counts below stay the real ones.
  await getEffectiveSiteSettings();
});

describe("each main page waits for the database as few times as possible", () => {
  // The session lookup (layout + requireStudent) is the first wave of EVERY page: one query, shared by layout and page.
  // So a page's total waiting = 1 (session) + its own waves. Limits are the numbers after the speed-up.

  it("student home: session + 3 queries sent together (chart and weak topics share one) = 2 waves, 4 queries", async () => {
    logIn(studentId);
    const m = await measure(() => DashboardPage());
    // The progress chart and the "Topics to practise" list are made from the same rows (one query).
    expect(m).toEqual({ queries: 4, waves: 2 });
  });

  it("history: session + 1 query = 2 waves", async () => {
    logIn(studentId);
    expect(await measure(() => HistoryPage())).toEqual({ queries: 2, waves: 2 });
  });

  it("subject page: session + ONE query (was two, one after the other) = 2 waves", async () => {
    logIn(studentId);
    const m = await measure(async () => SubjectPage({ params: Promise.resolve({ id: String(physicsId) }), searchParams: Promise.resolve({}) }));
    expect(m).toEqual({ queries: 2, waves: 2 });
  });

  it("test page: session + attempt and questions sent together = 2 waves (was 3)", async () => {
    logIn(studentId);
    const m = await measure(async () => TestPage({ params: Promise.resolve({ attemptId: String(openAttemptId) }), searchParams: Promise.resolve({}) }));
    expect(m).toEqual({ queries: 3, waves: 2 });
  });

  it("results page: session + attempt and marks sent together = 2 waves (was 3)", async () => {
    logIn(studentId);
    const m = await measure(async () => ResultsPage({ params: Promise.resolve({ attemptId: String(doneAttemptId) }) }));
    expect(m).toEqual({ queries: 3, waves: 2 });
  });

  it("start a test: 3 reads together, then ONE statement (no BEGIN / COMMIT) = 2 waves (was 7 round trips)", async () => {
    const m = await measure(() => startOrResumeAttempt(otherStudentId, motionId, "AS"));
    expect(m).toEqual({ queries: 4, waves: 2 });
    expect(meter.transactions).toBe(0);
  });

  it("resuming a test: the 3 reads together = 1 wave", async () => {
    const m = await measure(() => startOrResumeAttempt(otherStudentId, motionId, "AS"));
    expect(m).toEqual({ queries: 3, waves: 1 });
  });

  it("log in: the rate-limit counters (one query) and the account lookup together = 2 queries, 1 wave; no clean-up when there is nothing to clean", async () => {
    await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('c@x.com', 'Cy', $1, 'student', (SELECT id FROM classes LIMIT 1))", [await hashPassword("a-good-password-1")]);
    const form = new FormData();
    form.set("email", "c@x.com");
    form.set("password", "a-good-password-1");
    const m = await measure(async () => {
      try {
        await loginAction({}, form);
      } catch (err) {
        expect((err as Error).message).toBe("REDIRECT:/dashboard");
      }
    });
    expect(m).toEqual({ queries: 2, waves: 1 });
    // Wrong password: the lookups together, then the three failure counters together.
    form.set("password", "a-wrong-password-1");
    const bad = await measure(() => loginAction({}, form));
    expect(bad).toEqual({ queries: 5, waves: 2 });
    // The right password after a mistake also forgets the two counters of this person.
    form.set("password", "a-good-password-1");
    const after = await measure(async () => {
      try {
        await loginAction({}, form);
      } catch (err) {
        expect((err as Error).message).toBe("REDIRECT:/dashboard");
      }
    });
    expect(after).toEqual({ queries: 4, waves: 2 });
    expect(await rows("SELECT key FROM login_attempts WHERE key IN ('login:email:c@x.com', 'login:ip-email:10.0.0.1:c@x.com')")).toEqual([]);
  });

  it("teacher pages: the question list (count + page), one attempt, and a teacher's home each ask everything at once", async () => {
    const admin = await testAdmin();
    logIn(admin.id);
    expect(await measure(() => listQuestions({ page: 1 }))).toEqual({ queries: 1, waves: 1 });
    expect((await measure(() => getAttemptForReview(doneAttemptId))).waves).toBe(1);
    expect((await measure(() => getTeacherHome())).waves).toBe(1);
  });
});

describe("the speed-ups give the same answers as before", () => {
  it("subject with topics: counts per level, a subject with no questions, a subject with only empty topics, and a missing subject", async () => {
    const subject = await getSubjectWithTopics(physicsId);
    expect(subject?.name).toBe("Physics");
    expect(subject?.topics).toEqual([
      { id: expect.any(Number), name: "Forces", asCount: 0, a2Count: 1 },
      { id: motionId, name: "Motion", asCount: 2, a2Count: 0 },
    ]);

    await createSubject("Empty subject");
    const emptyId = (await rows("SELECT id FROM subjects WHERE name = 'Empty subject'"))[0].id as number;
    expect(await getSubjectWithTopics(emptyId)).toEqual({ id: emptyId, name: "Empty subject", topics: [] });
    await rows("INSERT INTO topics (subject_id, name) VALUES ($1, 'No questions here')", [emptyId]);
    expect(await getSubjectWithTopics(emptyId)).toEqual({ id: emptyId, name: "Empty subject", topics: [] });

    expect(await getSubjectWithTopics(999_999)).toBeNull();
    expect(await getSubjectWithTopics(0)).toBeNull();
  });

  it("someone else's attempt still looks like one that does not exist (tests page and results)", async () => {
    expect(await getTestForUser(openAttemptId, otherStudentId)).toBeNull();
    expect(await getResultsForUser(doneAttemptId, otherStudentId)).toBeNull();
    const mine = await getTestForUser(openAttemptId, studentId);
    expect(mine?.questions.length).toBe(2);
    const results = await getResultsForUser(doneAttemptId, studentId);
    expect(results?.rows.length).toBe(2);
  });

  it("starting a test creates the attempt AND one empty answer per question in the same statement; the same click twice resumes", async () => {
    const forces = (await rows("SELECT id FROM topics WHERE name = 'Forces'"))[0].id as number;
    const first = await startOrResumeAttempt(otherStudentId, forces, "A2");
    expect(first).toMatchObject({ ok: true, resumed: false });
    if (!first.ok) return;
    expect((await rows("SELECT count(*)::int AS n FROM answers WHERE attempt_id = $1", [first.attemptId]))[0].n).toBe(1);
    const again = await startOrResumeAttempt(otherStudentId, forces, "A2");
    expect(again).toEqual({ ok: true, attemptId: first.attemptId, resumed: true });
    // A topic with no questions at that level, and a topic that does not exist, are still refused.
    expect(await startOrResumeAttempt(otherStudentId, forces, "AS")).toMatchObject({ ok: false, reason: "empty" });
    expect(await startOrResumeAttempt(otherStudentId, 999_999, null)).toMatchObject({ ok: false, reason: "empty" });
  });
});

describe("the connection pool and the page frames", () => {
  it("the pool keeps connections warm and alive (a new TLS connection to a far database is slow)", async () => {
    // The REAL lib/db (not the in-memory one). A Pool opens no connection until the first query, so nothing is contacted.
    const { getPool } = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
    const pool = getPool();
    const options = (pool as unknown as { options: Record<string, unknown> }).options;
    expect(options.min).toBe(2);
    expect(options.keepAlive).toBe(true);
    expect(options.idleTimeoutMillis).toBeGreaterThanOrEqual(60_000);
    expect(options.max).toBeGreaterThanOrEqual(2);
    expect(pool.totalCount).toBe(0); // no connection was opened by this test
    await pool.end();
    delete (globalThis as unknown as { __pgPool?: unknown }).__pgPool;
  });

  it("the busy pages have a loading.tsx, so the screen changes at once and Next.js can prefetch their frame", () => {
    const root = path.resolve(__dirname, "..");
    for (const dir of ["app/dashboard", "app/history", "app/subjects/[id]", "app/test/[attemptId]", "app/admin"]) {
      const file = path.join(root, dir, "loading.tsx");
      expect(fs.existsSync(file), `${dir}/loading.tsx`).toBe(true);
      expect(fs.readFileSync(file, "utf8")).toContain("PageSkeleton");
    }
  });
});
