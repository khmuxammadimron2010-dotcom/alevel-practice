// Shared harness for the RED-TEAM tests (tests/security/*.test.ts).
//
// The attacks run against the project's REAL code. Only the web framework layer is faked:
//   - next/headers   -> a cookie jar and request headers we control ("what the browser sends")
//   - next/navigation-> redirect() / notFound() throw, so a test can see where a visitor was sent
//   - @/lib/db       -> an in-memory Postgres built from the real migrations (never the real database)
// Crucially, lib/auth.ts is NOT mocked: requireAdmin(), requireStudent(), getActiveUser() and the session
// cookie check all run for real, with real signed tokens, so a test that gets through really got through.
//
// Each test file starts with the same four lines (vi.mock is per file):
//   vi.mock("@/lib/db", async () => (await import("../helpers/pglite")).createMemoryDbModule());
//   vi.mock("next/headers", async () => (await import("./env")).headersModule());
//   vi.mock("next/navigation", async () => (await import("./env")).navigationModule());
//   vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
import { it } from "vitest";
import { createSessionToken } from "@/lib/session-token";
import { memoryDb } from "../helpers/pglite";

// Settings the app reads. Fake values only: nothing here is a real secret.
process.env.SESSION_SECRET = "red-team-test-secret-0123456789abcdef0123456789";
process.env.STUDENT_ACCESS_CODE = "red-team-class-code";
process.env.ADMIN_EMAIL = "teacher@redteam.test";
process.env.ADMIN_PASSWORD = "Teacher-password-for-tests-1";
export const SECRET = process.env.SESSION_SECRET;

/** What the "browser" sends with the next request, and what the server asked it to store. */
export const request = {
  cookie: undefined as string | undefined,
  headers: {} as Record<string, string>,
  setCookies: [] as { name: string; value: string; options: Record<string, unknown> }[],
  deletedCookies: [] as string[],
};

export function resetRequest() {
  request.cookie = undefined;
  request.headers = {};
  request.setCookies = [];
  request.deletedCookies = [];
}

export function headersModule() {
  return {
    cookies: async () => ({
      get: (name: string) => (name === "session" && request.cookie !== undefined ? { name, value: request.cookie } : undefined),
      set: (name: string, value: string, options: Record<string, unknown> = {}) => {
        request.setCookies.push({ name, value, options });
        if (name === "session") request.cookie = value; // the browser keeps what the server sets
      },
      delete: (name: string) => {
        request.deletedCookies.push(name);
        if (name === "session") request.cookie = undefined;
      },
    }),
    headers: async () => new Headers(request.headers),
  };
}

export class Redirected extends Error {
  constructor(public to: string) {
    super(`REDIRECT:${to}`);
  }
}
export class NotFound extends Error {
  digest = "NEXT_HTTP_ERROR_FALLBACK;404";
  constructor() {
    super("NEXT_NOT_FOUND");
  }
}
export function navigationModule() {
  return {
    redirect: (to: string) => {
      throw new Redirected(to);
    },
    notFound: () => {
      throw new NotFound();
    },
    useRouter: () => ({ push() {}, refresh() {}, replace() {} }),
    usePathname: () => "/",
    useSearchParams: () => new URLSearchParams(),
  };
}

/** The visitor's browser holds a genuine, correctly signed login cookie for this user. */
export function loginAs(userId: number, version = 0) {
  request.cookie = createSessionToken(userId, version, SECRET);
}
export function logout() {
  request.cookie = undefined;
}

/** Run something and say what happened: where it redirected, "not found", an error message, or its value. */
export async function outcome<T>(fn: () => Promise<T>): Promise<{ kind: "ok"; value: T } | { kind: "redirect"; to: string } | { kind: "notfound" } | { kind: "error"; message: string }> {
  try {
    return { kind: "ok", value: await fn() };
  } catch (err) {
    if (err instanceof Redirected) return { kind: "redirect", to: err.to };
    if (err instanceof NotFound) return { kind: "notfound" };
    return { kind: "error", message: err instanceof Error ? err.message : String(err) };
  }
}

// --- text that must never reach a student (teacher-only secrets) -------------------------------------
export const SECRETS = {
  point: "SCHEMEPOINT-9f3b7a",
  point2: "SCHEMEPOINT-second-9f3b7a",
  accepted: "ACCEPTEDANSWER-9f3b7a",
  reason: "REVIEWREASON-9f3b7a",
  originalFeedback: "ORIGINALFEEDBACK-9f3b7a",
  mcqCorrectText: "Hexadecimal-CORRECT-9f3b7a",
};
// (the correct MCQ option's text is a normal choice every student sees, so it is not in this pattern)
export const SECRET_PATTERN = /SCHEMEPOINT-|ACCEPTEDANSWER-|REVIEWREASON-|ORIGINALFEEDBACK-/;

/** Every property NAME in a rendered tree: a prop called "correctOption" would leak even if its value is just a number. */
export function flattenKeys(node: unknown): string[] {
  const keys = new Set<string>();
  const seen = new Set<unknown>();
  const walk = (n: unknown) => {
    if (!n || typeof n !== "object" || seen.has(n)) return;
    seen.add(n);
    if (Array.isArray(n)) return n.forEach(walk);
    for (const [k, v] of Object.entries(n as Record<string, unknown>)) {
      if (k !== "_owner" && k !== "_store") keys.add(k);
      walk(v);
    }
  };
  walk(node);
  return [...keys];
}

/**
 * Report-style marker for an attack that CURRENTLY SUCCEEDS. The test is written as the secure behaviour we WANT
 * (so it fails today) and wrapped in it.fails: the suite stays green, the name says "ATTACK SUCCEEDS", and the day
 * the hole is fixed this test turns red, telling you to change `vulnerable(` back to `it(`.
 */
/** Same idea as vulnerable(), for a missing safety layer (no attacker needed yet): shown as "HARDENING GAP". */
export const gap = (name: string, fn: () => Promise<void> | void, timeout?: number) =>
  (process.env.RED_TEAM_SHOW ? it : it.fails)(`HARDENING GAP: ${name}`, fn, timeout);

// Run with RED_TEAM_SHOW=1 to see each of these as a normal failing test, with the real assertion message.
export const vulnerable = (name: string, fn: () => Promise<void> | void, timeout?: number) =>
  (process.env.RED_TEAM_SHOW ? it : it.fails)(`ATTACK SUCCEEDS: ${name}`, fn, timeout);
export const QUESTION_PICTURE = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 0x11)]);
export const SCHEME_PICTURE = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 0x99)]);

/** Flatten a rendered React tree (what a server component returns) into one string of every text and prop value. */
export function flattenTree(node: unknown): string {
  const out: string[] = [];
  const seen = new Set<unknown>();
  const walk = (n: unknown) => {
    if (n === null || n === undefined || typeof n === "boolean" || typeof n === "function") return;
    if (typeof n === "string" || typeof n === "number" || typeof n === "bigint") {
      out.push(String(n));
      return;
    }
    if (typeof n !== "object" || seen.has(n)) return;
    seen.add(n);
    if (Array.isArray(n)) return n.forEach(walk);
    if (n instanceof Date) return void out.push(n.toISOString());
    if (n instanceof Uint8Array) return void out.push(Buffer.from(n).toString("latin1"));
    for (const [key, value] of Object.entries(n as Record<string, unknown>)) {
      if (key === "type" && typeof value === "function") continue;
      if (key === "_owner" || key === "_store") continue;
      walk(value);
    }
  };
  walk(node);
  return out.join("\n");
}

/** Two students (Alice, Bob), a teacher, and one of every kind of question, with secret markers in the schemes. */
export async function seedWorld() {
  const db = await memoryDb();
  const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;
  const classA = (await rows("INSERT INTO classes (name) VALUES ('Year 12A') RETURNING id"))[0].id as number;
  const classB = (await rows("INSERT INTO classes (name) VALUES ('Year 12B') RETURNING id"))[0].id as number;
  const user = async (email: string, name: string, role: string, classId: number | null) =>
    (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ($1, $2, 'not-a-real-hash', $3, $4) RETURNING id", [email, name, role, classId]))[0].id as number;
  const adminId = await user(process.env.ADMIN_EMAIL as string, "Teacher", "admin", null);
  const alice = await user("alice@redteam.test", "Alice", "student", classA);
  const bob = await user("bob@redteam.test", "Bob", "student", classB);

  const subjectId = (await rows("INSERT INTO subjects (name) VALUES ('Computer Science') RETURNING id"))[0].id as number;
  const topicId = (await rows("INSERT INTO topics (subject_id, name) VALUES ($1, 'Binary') RETURNING id", [subjectId]))[0].id as number;
  const question = async (type: string, text: string, max: number, options: string[] | null) =>
    (await rows("INSERT INTO questions (topic_id, level, type, text, options, max_marks) VALUES ($1, 'AS', $2, $3, $4::jsonb, $5) RETURNING id", [topicId, type, text, options ? JSON.stringify(options) : null, max]))[0].id as number;
  const long = await question("long", "Explain why computers use binary.", 3, null);
  const short = await question("short", "How many bits are in a byte?", 1, null);
  const mcq = await question("mcq", "Which is a base 16 system?", 1, ["Binary", "Denary", SECRETS.mcqCorrectText, "Octal"]);
  const pic = await question("long", "Answer the question [3]", 3, null);
  await db.run("INSERT INTO mark_schemes (question_id, points) VALUES ($1, $2::jsonb)", [long, JSON.stringify([SECRETS.point, SECRETS.point2])]);
  await db.run("INSERT INTO mark_schemes (question_id, accepted_answers) VALUES ($1, $2::jsonb)", [short, JSON.stringify(["8", SECRETS.accepted])]);
  await db.run("INSERT INTO mark_schemes (question_id, correct_option) VALUES ($1, 2)", [mcq]);
  await db.run("INSERT INTO mark_schemes (question_id, image, image_type) VALUES ($1, $2, 'image/png')", [pic, SCHEME_PICTURE]);
  await db.run("INSERT INTO question_images (question_id, content_type, data, version) VALUES ($1, 'image/png', $2, 'v1')", [pic, QUESTION_PICTURE]);
  await db.run("UPDATE questions SET image_url = $2 WHERE id = $1", [pic, `/api/question-images/${pic}?v=v1`]);
  return { db, rows, classA, classB, adminId, alice, bob, subjectId, topicId, q: { long, short, mcq, pic } };
}
export type World = Awaited<ReturnType<typeof seedWorld>>;
