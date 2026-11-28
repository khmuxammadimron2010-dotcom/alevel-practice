// RED TEAM, item 2 (+ forged cookies): a logged-out visitor and a logged-in student try EVERY admin page, route and
// server action, called directly, and then try to fool the login cookie. lib/auth.ts is the REAL one (see env.ts).
// A test here FAILS only if an attack gets through. Under test: lib/auth.ts, lib/session-token.ts, app/admin/**, app/actions/*.
import fs from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("../helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./env")).headersModule());
vi.mock("next/navigation", async () => (await import("./env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { SECRET, loginAs, logout, outcome, request, resetRequest, seedWorld, type World } from "./env";
import { createSessionToken } from "@/lib/session-token";

const ROOT = path.resolve(__dirname, "../..");
let w: World;

/** A fingerprint of everything an attacker might try to change. */
async function snapshot(): Promise<string> {
  const parts: string[] = [];
  for (const table of ["classes", "subjects", "topics", "questions", "mark_schemes", "users", "attempts", "answers"]) {
    const r = await w.rows(`SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM ${table} t`);
    parts.push(`${table}:${r[0].h}`);
  }
  return parts.join(",");
}

// --- every admin entry point, found on disk so a NEW page or action is attacked automatically -----------------
const adminEntries = import.meta.glob("../../app/admin/**/{page.tsx,route.ts}") as Record<string, () => Promise<Record<string, unknown>>>;
const actionFiles = import.meta.glob("../../app/actions/*.ts") as Record<string, () => Promise<Record<string, unknown>>>;
const adminActionFiles = Object.keys(actionFiles).filter((f) => /requireAdmin|requireStaff/.test(fs.readFileSync(path.resolve(__dirname, f), "utf8")));

const props = () => ({ params: Promise.resolve({ id: "1", attemptId: "1" }), searchParams: Promise.resolve({}) });
function attackForm(w: World): FormData {
  const f = new FormData();
  const fields: Record<string, string> = {
    answer_id: "1", mark: "0", feedback: "hacked", student_id: String(w.alice), class_id: String(w.classB), id: "1", name: "Hacked",
    subject_id: String(w.subjectId), subject: "Hacked", topic: "Hacked", level: "AS", type: "long", question: "Hacked?", max_marks: "9",
    marking_scheme: "free marks", options: "", correct_answer: "", image_url: "",
  };
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  f.set("file", new File(["topic,level,type,question,max_marks,marking_scheme\nHacked,AS,long,Hacked?,3,point"], "q.csv", { type: "text/csv" }));
  return f;
}

async function callEverythingAdmin(): Promise<{ file: string; what: string; result: Awaited<ReturnType<typeof outcome>> }[]> {
  const results: { file: string; what: string; result: Awaited<ReturnType<typeof outcome>> }[] = [];
  for (const [file, load] of Object.entries(adminEntries)) {
    const mod = await load();
    const fn = (mod.default ?? mod.GET) as (a: unknown, b: unknown) => Promise<unknown>;
    const arg = file.endsWith("route.ts") ? new Request("http://localhost/x") : props();
    results.push({ file, what: file.endsWith("route.ts") ? "GET" : "page", result: await outcome(() => fn(arg, props())) });
  }
  for (const file of adminActionFiles) {
    const mod = await actionFiles[file]();
    for (const [name, fn] of Object.entries(mod)) {
      if (typeof fn !== "function") continue;
      results.push({ file, what: name, result: await outcome(() => (fn as (a: unknown, b: FormData) => Promise<unknown>)({}, attackForm(w))) });
    }
  }
  return results;
}

beforeAll(async () => {
  w = await seedWorld();
}, 60_000);
beforeEach(() => resetRequest());

describe("the attack surface is found (guards against attacking nothing)", () => {
  it("finds every admin page/route and every admin action file", () => {
    expect(Object.keys(adminEntries).length).toBeGreaterThanOrEqual(14);
    expect(adminActionFiles.map((f) => path.basename(f))).toEqual(expect.arrayContaining(["classes.ts", "questions.ts", "review.ts", "students.ts", "subjects.ts", "topical.ts"]));
  });
});

describe("2a. a LOGGED-OUT visitor calls every admin page, route and action", () => {
  it("is turned away from all of them and nothing in the database changes", async () => {
    const before = await snapshot();
    logout();
    const results = await callEverythingAdmin();
    expect(results.length).toBeGreaterThanOrEqual(25); // 15 admin pages/routes + the admin actions
    const gotThrough = results.filter((r) => r.result.kind !== "redirect").map((r) => `${path.basename(path.dirname(r.file))}/${path.basename(r.file)} ${r.what}: ${JSON.stringify(r.result).slice(0, 120)}`);
    expect(gotThrough).toEqual([]);
    expect(results.every((r) => r.result.kind === "redirect" && r.result.to === "/login")).toBe(true);
    expect(await snapshot()).toBe(before);
  });
});

describe("2b. a logged-in STUDENT calls every admin page, route and action", () => {
  it("is turned away from all of them and nothing in the database changes (no marks, classes, passwords or questions)", async () => {
    const before = await snapshot();
    loginAs(w.alice);
    const results = await callEverythingAdmin();
    const gotThrough = results.filter((r) => r.result.kind !== "redirect").map((r) => `${path.basename(r.file)} ${r.what}: ${JSON.stringify(r.result).slice(0, 120)}`);
    expect(gotThrough).toEqual([]);
    expect(await snapshot()).toBe(before);
  });

  it("control: the REAL teacher cookie does get through (so the checks above are not just failing for another reason)", async () => {
    loginAs(w.adminId);
    const { default: AdminPage } = (await adminEntries["../../app/admin/page.tsx"]()) as { default: (p: unknown) => Promise<unknown> };
    const result = await outcome(() => AdminPage(props()));
    expect(result.kind).toBe("ok");
  });
});

describe("2c. a logged-out visitor on STUDENT pages, routes and actions", () => {
  it("every student page sends them to /login", async () => {
    const pages = import.meta.glob("../../app/{dashboard,history,subjects,test}/**/page.tsx") as Record<string, () => Promise<{ default: (p: unknown) => Promise<unknown> }>>;
    expect(Object.keys(pages).length).toBeGreaterThanOrEqual(5);
    logout();
    for (const [file, load] of Object.entries(pages)) {
      const result = await outcome(() => load().then((m) => m.default(props())));
      expect(result, file).toEqual({ kind: "redirect", to: "/login" });
    }
  });

  it("the status route and the question-picture route refuse a visitor (401) and give nothing away", async () => {
    logout();
    const { GET: status } = await import("@/app/api/attempts/[id]/status/route");
    const { GET: picture } = await import("@/app/api/question-images/[id]/route");
    const a = await status(new Request("http://x"), { params: Promise.resolve({ id: "1" }) });
    const b = await picture(new Request("http://x"), { params: Promise.resolve({ id: String(w.q.pic) }) });
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(Buffer.from(await b.arrayBuffer()).equals(Buffer.from("Please log in."))).toBe(true);
  });

  it("the student actions refuse a visitor: save says 'login', start/finish/change-password redirect", async () => {
    logout();
    const { saveAnswerAction, startTestAction, finishAttemptAction } = await import("@/app/actions/attempts");
    const { changePasswordAction } = await import("@/app/actions/password");
    expect(await saveAnswerAction(1, w.q.long, "x", 1)).toEqual({ ok: false, reason: "login" });
    const start = new FormData();
    start.set("topic_id", String(w.topicId));
    expect((await outcome(() => startTestAction(start))).kind).toBe("redirect");
    expect((await outcome(() => finishAttemptAction(1))).kind).toBe("redirect");
    const pw = new FormData();
    pw.set("current", "x");
    pw.set("next", "a-brand-new-password");
    pw.set("confirm", "a-brand-new-password");
    expect(await outcome(() => changePasswordAction({}, pw))).toEqual({ kind: "redirect", to: "/login" });
  });

  it("the TEACHER cannot use student-only actions either (an admin is not a student)", async () => {
    loginAs(w.adminId);
    const { startTestAction, finishAttemptAction } = await import("@/app/actions/attempts");
    const start = new FormData();
    start.set("topic_id", String(w.topicId));
    expect(await outcome(() => startTestAction(start))).toEqual({ kind: "redirect", to: "/admin" });
    expect(await outcome(() => finishAttemptAction(1))).toEqual({ kind: "redirect", to: "/admin" });
  });
});

describe("2d. forged and damaged login cookies are all refused by the REAL session check", () => {
  const forgeries: [string, () => string | undefined][] = [
    ["no cookie at all", () => undefined],
    ["empty cookie", () => ""],
    ["random text", () => "not-a-token"],
    ["valid shape, made-up signature", () => `${w.adminId}.0.${Math.floor(Date.now() / 1000) + 9999}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`],
    ["teacher's id signed with ANOTHER secret", () => createSessionToken(w.adminId, 0, "some-other-secret-0123456789abcdef0123456789")],
    ["student's real token with the user id changed to the teacher's", () => createSessionToken(w.alice, 0, SECRET).replace(/^\d+/, String(w.adminId))],
    ["student's real token with the expiry pushed 10 years on", () => createSessionToken(w.alice, 0, SECRET).replace(/^(\d+\.\d+\.)\d+/, `$1${Math.floor(Date.now() / 1000) + 315_360_000}`)],
    ["the teacher's token, but EXPIRED yesterday", () => createSessionToken(w.adminId, 0, SECRET, Math.floor(Date.now() / 1000) - 8 * 24 * 3600)],
    ["the teacher's token with the wrong session version", () => createSessionToken(w.adminId, 5, SECRET)],
    ["a token for a user that does not exist", () => createSessionToken(987654, 0, SECRET)],
    ["the old three-part cookie format", () => `${w.adminId}.${Math.floor(Date.now() / 1000) + 9999}.deadbeef`],
    ["a 100,000-character cookie", () => "A".repeat(100_000)],
    ["the teacher's token with a negative user id", () => `-${w.adminId}.0.${Math.floor(Date.now() / 1000) + 9999}.x`],
    ["a token with a SQL-ish user id", () => `1 OR 1=1.0.${Math.floor(Date.now() / 1000) + 9999}.x`],
  ];

  for (const [name, make] of forgeries) {
    it(`refuses: ${name}`, async () => {
      const before = await snapshot();
      request.cookie = make();
      const { createClassAction } = await import("@/app/actions/classes");
      const f = new FormData();
      f.set("name", "Forged class");
      const result = await outcome(() => createClassAction({}, f));
      expect(result.kind, JSON.stringify(result)).toBe("redirect");
      expect(await snapshot()).toBe(before);
    });
  }

  it("refuses a real, correctly signed student cookie on an admin action (wrong ROLE, right signature)", async () => {
    loginAs(w.alice);
    const { createClassAction } = await import("@/app/actions/classes");
    const f = new FormData();
    f.set("name", "Student-made class");
    expect(await outcome(() => createClassAction({}, f))).toEqual({ kind: "redirect", to: "/dashboard" });
  });

  it("a student whose password was reset (session version bumped) is logged out on ALL old cookies", async () => {
    const stale = createSessionToken(w.bob, 0, SECRET);
    await w.rows("UPDATE users SET session_version = session_version + 1 WHERE id = $1", [w.bob]);
    request.cookie = stale;
    const { default: Dashboard } = (await import("@/app/dashboard/page")) as { default: () => Promise<unknown> };
    expect(await outcome(() => Dashboard())).toEqual({ kind: "redirect", to: "/login" });
    await w.rows("UPDATE users SET session_version = 0 WHERE id = $1", [w.bob]);
  });

  it("a user who must change their password cannot use any other page or action until they do", async () => {
    await w.rows("UPDATE users SET must_change_password = true WHERE id = $1", [w.bob]);
    loginAs(w.bob);
    const { default: Dashboard } = (await import("@/app/dashboard/page")) as { default: () => Promise<unknown> };
    expect(await outcome(() => Dashboard())).toEqual({ kind: "redirect", to: "/change-password" });
    const { saveAnswerAction } = await import("@/app/actions/attempts");
    expect(await saveAnswerAction(1, w.q.long, "x", 1)).toEqual({ ok: false, reason: "login" }); // refused, not saved
    const { GET: picture } = await import("@/app/api/question-images/[id]/route");
    expect((await picture(new Request("http://x"), { params: Promise.resolve({ id: String(w.q.pic) }) })).status).toBe(401);
    await w.rows("UPDATE users SET must_change_password = false WHERE id = $1", [w.bob]);
  });
});
