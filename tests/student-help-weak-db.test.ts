// Job H: the dashboard's "Topics to practise" list, the /help page and the student-only "Help" link.
// Runs the REAL pages and query code on the in-memory Postgres (tests/helpers/pglite.ts); the real database is never touched.
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => {
  process.env.SESSION_SECRET = "s".repeat(48); // a throw-away secret, only for this test
  return { cookie: "" };
});
vi.mock("@/lib/db", async () => await (await import("./helpers/pglite")).createMemoryDbModule());
// The real <Avatar/> is async; renderToStaticMarkup cannot wait for it (see the helper).
vi.mock("@/components/Avatar", async () => (await import("./helpers/sync-avatar")).syncAvatarModule());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "session" && jar.cookie ? { name, value: jar.cookie } : undefined),
    set: () => undefined,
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
  usePathname: () => "/",
}));
// No request here, so React's cache() is switched off (each call looks the user up again).
vi.mock("react", async (importOriginal) => ({ ...(await importOriginal<typeof import("react")>()), cache: <T,>(fn: T) => fn }));

import { memoryDb } from "./helpers/pglite";
import { createSessionToken } from "@/lib/session-token";
import DashboardPage from "@/app/dashboard/page";
import HelpPage from "@/app/help/page";
import RootLayout from "@/app/layout";
import { getMyWeakTopics } from "@/lib/student/weak-topics";

let db: Awaited<ReturnType<typeof memoryDb>>;
const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;
const logIn = (id: number, version = 0) => void (jar.cookie = createSessionToken(id, version, process.env.SESSION_SECRET!));
const logOut = () => void (jar.cookie = "");

const ids = { ann: 0, bob: 0, admin: 0, teacher: 0, pendingTeacher: 0, mustChange: 0, forces: 0, motion: 0, waves: 0, physics: 0 };

/** One finished test with a given score for a student. */
async function finished(userId: number, topicId: number, level: string | null, mark: number, max: number, provisional = false) {
  const attempt = (
    await rows(
      `INSERT INTO attempts (user_id, subject_id, topic_id, level, status, total_mark, max_total, done_at)
       VALUES ($1, $2, $3, $4, 'done', $5, $6, now()) RETURNING id`,
      [userId, ids.physics, topicId, level, mark, max],
    )
  )[0].id as number;
  if (provisional) {
    const q = (await rows("SELECT id FROM questions WHERE topic_id = $1 LIMIT 1", [topicId]))[0].id as number;
    await rows("INSERT INTO answers (attempt_id, question_id, needs_review) VALUES ($1, $2, true)", [attempt, q]);
  }
}

beforeAll(async () => {
  db = await memoryDb();
  const user = async (email: string, name: string, role: string, extra = "") =>
    (await rows(`INSERT INTO users (email, name, password_hash, role${extra ? ", " + extra.split("|")[0] : ""}) VALUES ($1, $2, 'x', $3${extra ? ", " + extra.split("|")[1] : ""}) RETURNING id`, [email, name, role]))[0].id as number;
  const classId = (await rows("INSERT INTO classes (name) VALUES ('12A') RETURNING id"))[0].id as number;
  ids.ann = (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('ann@x.com', 'Ann', 'x', 'student', $1) RETURNING id", [classId]))[0].id as number;
  ids.bob = (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('bob@x.com', 'Bob', 'x', 'student', $1) RETURNING id", [classId]))[0].id as number;
  ids.admin = await user("admin@x.com", "Hakimov", "admin");
  ids.teacher = await user("t@x.com", "Tia", "teacher", "teacher_status|'approved'");
  ids.pendingTeacher = await user("p@x.com", "Pat", "teacher", "teacher_status|'pending'");
  ids.mustChange = (await rows("INSERT INTO users (email, name, password_hash, role, class_id, must_change_password) VALUES ('m@x.com', 'Mo', 'x', 'student', $1, true) RETURNING id", [classId]))[0].id as number;

  ids.physics = (await rows("INSERT INTO subjects (name) VALUES ('Physics') RETURNING id"))[0].id as number;
  for (const name of ["Motion", "Forces", "Waves"]) {
    const t = (await rows("INSERT INTO topics (subject_id, name) VALUES ($1, $2) RETURNING id", [ids.physics, name]))[0].id as number;
    ids[name.toLowerCase() as "motion" | "forces" | "waves"] = t;
    await rows(
      `INSERT INTO questions (topic_id, level, type, text, max_marks) VALUES ($1, 'AS', 'short', $2, 1)`,
      [t, `Question about ${name}`],
    );
  }

  // Ann: Forces 20 %, Motion 50 % (provisional), Waves 90 %. Bob: only Waves 0 %.
  await finished(ids.ann, ids.forces, "AS", 2, 10);
  await finished(ids.ann, ids.motion, "AS", 5, 10, true);
  await finished(ids.ann, ids.waves, "AS", 9, 10);
  await finished(ids.bob, ids.waves, "AS", 0, 10);
  // Ann also has an unfinished test: it must not count.
  await rows("INSERT INTO attempts (user_id, subject_id, topic_id, level, status) VALUES ($1, $2, $3, 'AS', 'in_progress')", [ids.ann, ids.physics, ids.waves]);
});

describe("Topics to practise: a student only sees their own data", () => {
  it("ranks Ann's own finished topics, lowest average first, and ignores unfinished tests", async () => {
    const list = await getMyWeakTopics(ids.ann);
    expect(list.map((w) => [w.label, w.percent])).toEqual([
      ["Physics - Forces", 20],
      ["Physics - Motion", 50],
      ["Physics - Waves", 90],
    ]);
    expect(list.find((w) => w.label.endsWith("Motion"))?.provisional).toBe(true);
    expect(list[0]).toMatchObject({ topicId: ids.forces, subjectId: ids.physics, startLevel: "AS" });
  });

  it("never mixes in another student's tests (Bob's 0 % on Waves does not drag Ann's down)", async () => {
    expect((await getMyWeakTopics(ids.bob)).map((w) => [w.label, w.percent])).toEqual([["Physics - Waves", 0]]);
    expect((await getMyWeakTopics(ids.ann)).find((w) => w.label.endsWith("Waves"))?.percent).toBe(90);
  });

  it("a student with no finished test gets an empty list", async () => {
    expect(await getMyWeakTopics(ids.mustChange)).toEqual([]);
  });

  it("the dashboard shows the list with Start forms for Ann, and the friendly empty state for a new student", async () => {
    logIn(ids.ann);
    const html = renderToStaticMarkup(await DashboardPage());
    expect(html).toContain("Topics to practise");
    expect(html).toContain("Physics - Forces");
    expect(html).toContain("20%");
    expect(html).toContain('name="topic_id"');
    expect(html).not.toContain("Finish a test and your weakest topics will show up here");

    // a brand-new student (no finished test)
    const fresh = (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('new@x.com', 'Nia', 'x', 'student', (SELECT id FROM classes LIMIT 1)) RETURNING id"))[0].id as number;
    logIn(fresh);
    const empty = renderToStaticMarkup(await DashboardPage());
    expect(empty).toContain("Topics to practise");
    expect(empty).toContain("Finish a test and your weakest topics will show up here");
    expect(empty).toContain('href="/help"');
  });

  it("the weak-topic query and helper read only the student's own attempts and never the scheme", () => {
    // The weak-topic list is made from the same query as the progress chart, which lives in progress.ts.
    const src = fs.readFileSync(path.resolve(__dirname, "../lib/student/progress.ts"), "utf8");
    expect(src).toMatch(/a\.user_id = \$1/);
    for (const file of ["progress.ts", "weak-topics.ts"]) {
      const text = fs.readFileSync(path.resolve(__dirname, "../lib/student", file), "utf8");
      expect(text, file).not.toMatch(/mark_schemes|correct_option|accepted_answers|review_reason|original_|overridden_|reviewed_/);
    }
  });
});

describe("/help is for students only", () => {
  const go = async () => {
    try {
      await HelpPage();
      return "OK";
    } catch (err) {
      return (err as Error).message;
    }
  };

  it("shows a student the help text", async () => {
    logIn(ids.ann);
    const html = renderToStaticMarkup(await HelpPage());
    for (const word of ["Saved", "Saving", "No connection", "Finish test", "provisional", "never shown"]) {
      expect(html.toLowerCase()).toContain(word.toLowerCase());
    }
  });

  it("sends everybody else away", async () => {
    logOut();
    expect(await go()).toBe("REDIRECT:/login");
    logIn(ids.admin);
    expect(await go()).toBe("REDIRECT:/admin");
    logIn(ids.teacher);
    expect(await go()).toBe("REDIRECT:/admin");
    logIn(ids.pendingTeacher);
    expect(await go()).toBe("REDIRECT:/waiting-approval");
    logIn(ids.mustChange);
    expect(await go()).toBe("REDIRECT:/change-password");
  });

  it("calls requireStudent before anything else, and has no client code or inline style", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../app/help/page.tsx"), "utf8");
    expect(src).toMatch(/export default async function HelpPage\(\) \{\s*await requireStudent\(\);/);
    expect(src).not.toMatch(/use client|style=|<script/);
  });
});

describe("the Help link in the top bar", () => {
  const nav = async () => renderToStaticMarkup(await RootLayout({ children: null }));

  it("a student has it", async () => {
    logIn(ids.ann);
    expect(await nav()).toContain('href="/help"');
  });

  it("nobody else has it: logged out, Hakimov, approved teacher, waiting teacher, must-change-password student", async () => {
    logOut();
    expect(await nav()).not.toContain('href="/help"');
    for (const id of [ids.admin, ids.teacher, ids.pendingTeacher, ids.mustChange]) {
      logIn(id);
      expect(await nav(), `user ${id}`).not.toContain('href="/help"');
    }
  });
});
