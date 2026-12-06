// Retiring questions: the Hakimov's actions and the /admin/questions screen. REAL guards (lib/auth.ts), REAL actions and pages, real signed
// session cookies, on a throw-away in-memory Postgres (nothing real).
//  1. only the Hakimov: logged-out, a student, an approved and a pending teacher are turned away from EVERY action, nothing changes
//  2. the Hakimov can retire / restore one question, check and confirm a replacement, and restore all of a subject
//  3. hostile ids and values are refused without an error or a change; a stale number or a changed subject retires nothing
//  4. the screen: the Hakimov gets the box and the buttons; a teacher sees the badge and the filter only; the assign box follows the filter
import fs from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const revalidate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));

import { flattenTree, loginAs, outcome, resetRequest, seedWorld, type World } from "./security/env";
import * as retireActions from "@/app/actions/question-retire";
import { replaceQuestionsAction, restoreAllRetiredAction, setQuestionRetiredAction } from "@/app/actions/question-retire";
import { assignQuestionsAction } from "@/app/actions/question-owners";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let w: World;
let admin: number, tA: number, tPending: number;
let subj: number, other: number; // the subject under test, and a second one that must never be touched
const q: Record<string, number> = {};

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
async function makeTeacher(email: string, status: "pending" | "approved") {
  return (await w.rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ($1, $2, 'x', 'teacher', $3) RETURNING id", [email, email.split("@")[0], status]))[0].id as number;
}
async function addQuestion(key: string, topicId: number, text: string, marks: number, picture: boolean) {
  q[key] = (await w.rows("INSERT INTO questions (topic_id, level, type, text, max_marks, image_url) VALUES ($1, 'AS', 'long', $2, $3, $4) RETURNING id", [topicId, text, marks, picture ? `/api/question-images/0?v=${key}` : null]))[0].id as number;
  await w.rows("INSERT INTO mark_schemes (question_id, points) VALUES ($1, $2::jsonb)", [q[key], JSON.stringify([`SCHEMEPOINT-${key}`])]);
}
const retiredIds = async () => (await w.rows("SELECT id FROM questions WHERE retired_at IS NOT NULL ORDER BY id")).map((r) => r.id as number);
const fingerprint = async () => JSON.stringify(await w.rows("SELECT id, text, max_marks, owner_id, retired_at, retired_by, updated_at FROM questions ORDER BY id"));
const unretireAll = () => w.rows("UPDATE questions SET retired_at = NULL, retired_by = NULL");
const stateOf = <T,>(r: Awaited<ReturnType<typeof outcome>>): T => (r.kind === "ok" ? (r.value as T) : ({ error: `NOT RUN: ${JSON.stringify(r)}` } as T));
type Replace = Awaited<ReturnType<typeof replaceQuestionsAction>>;
const replace = async (fields: Record<string, string>) => stateOf<Replace>(await outcome(() => replaceQuestionsAction({}, form(fields))));
const retireOne = async (fields: Record<string, string>) => stateOf<{ error?: string; done?: string }>(await outcome(() => setQuestionRetiredAction({}, form(fields))));
const restoreAll = async (fields: Record<string, string>) => stateOf<{ error?: string; done?: string }>(await outcome(() => restoreAllRetiredAction({}, form(fields))));

// Layout of the subject under test (Computer Science is the seeded subject and stays out of the way):
//   P1 picture "...Question 1" 3 marks  + text T1a (1) and T1b (2) with the same source line  -> fully covered (replaceable)
//   P2 picture "...Question 2" 3 marks  + text T2a (1)                                        -> only partly covered
//   P3 picture "...Question 3" 3 marks  (no text version)                                      -> no text version
const SRC = (n: number) => `May/June 2021 · Paper 11 · Question ${n}`;

beforeAll(async () => {
  w = await seedWorld();
  admin = w.adminId;
  tA = await makeTeacher("terry.a@retire.test", "approved");
  tPending = await makeTeacher("pat.pending@retire.test", "pending");
  subj = (await w.rows("INSERT INTO subjects (name) VALUES ('Retire Subject') RETURNING id"))[0].id as number;
  other = (await w.rows("INSERT INTO subjects (name) VALUES ('Untouched Subject') RETURNING id"))[0].id as number;
  const topic = (await w.rows("INSERT INTO topics (subject_id, name) VALUES ($1, '1.1 Data') RETURNING id", [subj]))[0].id as number;
  const otherTopic = (await w.rows("INSERT INTO topics (subject_id, name) VALUES ($1, '9.9 Other') RETURNING id", [other]))[0].id as number;
  await addQuestion("P1", topic, `${SRC(1)}\n(a) [1], (b) [2]`, 3, true);
  await addQuestion("T1a", topic, `${SRC(1)}\nText version of part (a)`, 1, false);
  await addQuestion("T1b", topic, `${SRC(1)}\nText version of part (b)`, 2, false);
  await addQuestion("P2", topic, `${SRC(2)}\n(a) [3]`, 3, true);
  await addQuestion("T2a", topic, `${SRC(2)}\nText version of part (a)`, 1, false);
  await addQuestion("P3", topic, `${SRC(3)}\n(a) [3]`, 3, true);
  // the same pattern in ANOTHER subject: it must never be touched by an action aimed at `subj`
  await addQuestion("OP", otherTopic, `${SRC(1)}\n(a) [1], (b) [2]`, 3, true);
  await addQuestion("OT", otherTopic, `${SRC(1)}\nText version`, 3, false);
}, 60_000);

beforeEach(async () => {
  resetRequest();
  revalidate.mockClear();
  await unretireAll();
});

// =====================================================================================================================
describe("1. only the Hakimov", () => {
  const exported = Object.entries(retireActions).filter(([, fn]) => typeof fn === "function") as [string, (prev: unknown, data: FormData) => Promise<unknown>][];
  const allFields = () => ({ id: String(q.P1), retired: "1", subject_id: String(subj), step: "apply", expected: "1", expected_subject: String(subj), confirm: "yes" });

  it("finds all three actions (guards against testing nothing)", () => {
    expect(exported.map(([name]) => name).sort()).toEqual(["replaceQuestionsAction", "restoreAllRetiredAction", "setQuestionRetiredAction"]);
  });

  it("a logged-out visitor, a student, an approved teacher and a waiting teacher are turned away from every action; nothing changes", async () => {
    // a retired question too, so "restore all" would have something to change
    await w.rows("UPDATE questions SET retired_at = now() WHERE id = $1", [q.P3]);
    const before = await fingerprint();
    const cases: [string, () => void, string][] = [
      ["logged out", () => resetRequest(), "/login"],
      ["a student", () => loginAs(w.alice), "/dashboard"],
      ["an APPROVED teacher", () => loginAs(tA), "/admin"],
      ["a waiting teacher", () => loginAs(tPending), "/waiting-approval"],
    ];
    for (const [label, login, to] of cases) {
      for (const [name, fn] of exported) {
        resetRequest();
        login();
        expect(await outcome(() => fn({}, form(allFields()))), `${label}: ${name}`).toEqual({ kind: "redirect", to });
      }
    }
    expect(await fingerprint()).toBe(before);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it("every action calls requireAdmin as its very first await, and never requireStaff", () => {
    const src = read("app/actions/question-retire.ts");
    const names = [...src.matchAll(/^export async function (\w+)\(/gm)].map((m) => m[1]);
    expect(names.sort()).toEqual(exported.map(([n]) => n).sort());
    for (const name of names) {
      expect(src, name).toMatch(new RegExp(`export async function ${name}\\([^)]*\\)[^{]*\\{\\s*const admin = await requireAdmin\\(\\);`));
    }
    expect(src).not.toMatch(/requireStaff|getActiveUser|getCurrentUser/);
  });
});

// =====================================================================================================================
describe("2. the Hakimov retires and restores", () => {
  beforeEach(() => loginAs(admin));

  it("retires and restores ONE question, recording who, and touching nothing else", async () => {
    const before = JSON.parse(await fingerprint()) as { id: number; retired_at: unknown }[];
    expect(await retireOne({ id: String(q.P3), retired: "1" })).toEqual({ done: "Retired." });
    expect(await retiredIds()).toEqual([q.P3]);
    expect((await w.rows("SELECT retired_by FROM questions WHERE id = $1", [q.P3]))[0].retired_by).toBe(admin);
    // nothing else about any question moved (not even updated_at); only the retired columns of that one question
    const after = JSON.parse(await fingerprint()) as { id: number; retired_at: unknown; retired_by: unknown }[];
    for (const [i, row] of after.entries()) {
      if (row.id === q.P3) continue;
      expect(row, `question ${row.id}`).toEqual(before[i]);
    }
    expect(revalidate).toHaveBeenCalledWith("/admin/questions");
    expect(revalidate).toHaveBeenCalledWith("/", "layout");

    expect(await retireOne({ id: String(q.P3), retired: "0" })).toEqual({ done: "Restored." });
    expect(await retiredIds()).toEqual([]);
    expect((await w.rows("SELECT retired_by FROM questions WHERE id = $1", [q.P3]))[0].retired_by).toBeNull();
  });

  it("says so (and changes nothing) when the question is already in that state or does not exist", async () => {
    expect((await retireOne({ id: String(q.P3), retired: "0" })).error).toMatch(/Nothing changed/); // never retired
    expect((await retireOne({ id: "987654", retired: "1" })).error).toMatch(/Nothing changed/);
    expect(await retiredIds()).toEqual([]);
  });

  it("Check shows the numbers and changes nothing; confirming with the same number retires exactly the fully covered picture questions", async () => {
    const before = await fingerprint();
    const totalBefore = (await w.rows("SELECT count(*)::int AS n FROM questions"))[0].n as number;
    const checked = await replace({ subject_id: String(subj), step: "check" });
    expect(checked.preview).toEqual({ subjectId: subj, subject: "Retire Subject", replaceable: 1, partial: 1, unmatched: 1 });
    expect(await fingerprint()).toBe(before);
    expect(revalidate).not.toHaveBeenCalled();

    const done = await replace({ subject_id: String(subj), step: "apply", expected: "1", expected_subject: String(subj) });
    expect(done.done).toMatch(/^Done\. 1 question in Retire Subject retired\. Nothing was deleted/);
    expect(await retiredIds()).toEqual([q.P1]); // the text versions, the partly covered one and the other subject stay in use
    expect(revalidate).toHaveBeenCalledWith("/", "layout");
    // nothing was deleted: the question and its scheme are still there
    expect((await w.rows("SELECT count(*)::int AS n FROM questions"))[0].n).toBe(totalBefore);
    expect((await w.rows("SELECT count(*)::int AS n FROM mark_schemes WHERE question_id = $1", [q.P1]))[0].n).toBe(1);
    // a second check now finds nothing left to retire
    expect((await replace({ subject_id: String(subj), step: "check" })).preview).toMatchObject({ replaceable: 0, partial: 1, unmatched: 1 });
  });

  it("a subject with no text versions yet has nothing to retire (the screen then says: upload the text questions first)", async () => {
    const result = await replace({ subject_id: String(w.subjectId), step: "check" });
    expect(result.preview?.replaceable).toBe(0);
    expect((await replace({ subject_id: String(w.subjectId), step: "apply", expected: "0", expected_subject: String(w.subjectId) })).error).toMatch(/nothing to retire/i);
    expect(await retiredIds()).toEqual([]);
  });

  it("Restore all brings back every retired question of that subject only, and only after confirmation", async () => {
    await w.rows("UPDATE questions SET retired_at = now(), retired_by = $2 WHERE id = ANY($1::int[])", [[q.P1, q.P3, q.OP], admin]);
    expect((await restoreAll({ subject_id: String(subj) })).error).toMatch(/confirm/i); // the first click only asks
    expect((await restoreAll({ subject_id: String(subj), confirm: "maybe" })).error).toMatch(/confirm/i);
    expect(await retiredIds()).toEqual([q.P1, q.P3, q.OP]);

    expect((await restoreAll({ subject_id: String(subj), confirm: "yes" })).done).toBe("Done. 2 questions in Retire Subject restored.");
    expect(await retiredIds()).toEqual([q.OP]); // the other subject is untouched
    expect((await restoreAll({ subject_id: String(subj), confirm: "yes" })).done).toBe("Done. 0 questions in Retire Subject restored.");
  });
});

// =====================================================================================================================
describe("3. hostile input and stale numbers", () => {
  beforeEach(() => loginAs(admin));

  it("made-up question ids and values are refused without an error being thrown, and nothing changes", async () => {
    const before = await fingerprint();
    for (const id of ["", "abc", "-1", "0", "1.5", "1e3", "0x10", " 3", "99999999999", "99999999999999999999", `${q.P1} OR 1=1`, `${q.P1}; DROP TABLE questions;--`, "Infinity", "NaN"]) {
      expect(await retireOne({ id, retired: "1" }), `id ${JSON.stringify(id)}`).toMatchObject({ error: expect.any(String) });
    }
    for (const retired of ["", "2", "true", "yes", "-1", "1 OR 1=1"]) {
      expect(await retireOne({ id: String(q.P1), retired }), `retired ${JSON.stringify(retired)}`).toMatchObject({ error: expect.any(String) });
    }
    expect(await retireOne({})).toMatchObject({ error: expect.any(String) }); // fields missing altogether
    expect(await fingerprint()).toBe(before);
    expect((await w.rows("SELECT count(*)::int AS n FROM questions"))[0].n).toBeGreaterThan(8); // the table is still there
  });

  it("made-up subject ids are refused in every step and change nothing", async () => {
    const before = await fingerprint();
    for (const subject_id of ["", "abc", "-5", "0", "99999999999", "987654", "1 OR 1=1", "1e2"]) {
      for (const step of ["check", "apply"]) {
        expect((await replace({ subject_id, step, expected: "1", expected_subject: subject_id })).error, `${subject_id} ${step}`).toMatch(/choose a subject/i);
      }
      expect((await restoreAll({ subject_id, confirm: "yes" })).error, subject_id).toMatch(/choose a subject/i);
    }
    expect(await fingerprint()).toBe(before);
  });

  it("a stale or made-up confirmed number retires nothing (the number must be exactly the real one)", async () => {
    const before = await fingerprint();
    for (const expected of ["2", "3", "0", "-1", "abc", "", "1.0", "01", "99999999999"]) {
      const r = await replace({ subject_id: String(subj), step: "apply", expected, expected_subject: String(subj) });
      expect(r.error, `expected ${JSON.stringify(expected)}`).toBeTruthy();
      expect(r.done).toBeUndefined();
    }
    expect((await replace({ subject_id: String(subj), step: "apply", expected: "2", expected_subject: String(subj) })).error).toMatch(/changed while you were deciding \(it is now 1\)/);
    expect(await fingerprint()).toBe(before);
    // a teacher added a second fully covered picture question after the Hakimov checked: the old number is refused
    const topic = (await w.rows("SELECT topic_id FROM questions WHERE id = $1", [q.P1]))[0].topic_id as number;
    await addQuestion("P4", topic, `${SRC(4)}\n(a) [1]`, 1, true);
    await addQuestion("T4", topic, `${SRC(4)}\nText version`, 1, false);
    expect((await replace({ subject_id: String(subj), step: "apply", expected: "1", expected_subject: String(subj) })).error).toMatch(/it is now 2/);
    expect(await retiredIds()).toEqual([]);
    expect((await replace({ subject_id: String(subj), step: "apply", expected: "2", expected_subject: String(subj) })).done).toMatch(/^Done\. 2 questions/);
    expect(await retiredIds()).toEqual([q.P1, q.P4]);
    await w.rows("DELETE FROM questions WHERE id = ANY($1::int[])", [[q.P4, q.T4]]); // put the layout back for the later tests
    delete q.P4;
    delete q.T4;
  });

  it("changing the subject after checking is refused, even when the number matches (and a missing confirmation is refused)", async () => {
    const before = await fingerprint();
    for (const expected_subject of [String(other), String(w.subjectId), "", "abc"]) {
      expect((await replace({ subject_id: String(subj), step: "apply", expected: "1", expected_subject })).error, expected_subject).toMatch(/changed the subject/);
    }
    expect((await replace({ subject_id: String(subj), step: "apply", expected: "1" })).error).toMatch(/changed the subject/);
    expect(await fingerprint()).toBe(before);
    // no step at all is only a check, never a change
    expect((await replace({ subject_id: String(subj), expected: "1", expected_subject: String(subj) })).preview).toBeTruthy();
    expect(await fingerprint()).toBe(before);
  });
});

// =====================================================================================================================
describe("4. the screen", () => {
  type El = { type?: unknown; props?: Record<string, unknown> };
  /** Every React element in a rendered page (a server component's return value) that matches. */
  function findAll(node: unknown, match: (el: El) => boolean, found: El[] = [], seen = new Set<unknown>()): El[] {
    if (!node || typeof node !== "object" || seen.has(node)) return found;
    seen.add(node);
    if (Array.isArray(node)) {
      node.forEach((n) => findAll(n, match, found, seen));
      return found;
    }
    const el = node as El;
    if (el.props && match(el)) found.push(el);
    if (el.props) for (const value of Object.values(el.props)) findAll(value, match, found, seen);
    return found;
  }
  const named = (name: string) => (el: El) => typeof el.type === "function" && el.type.name === name;
  const badges = (page: unknown) => findAll(page, (el) => el.type === "span" && typeof el.props?.className === "string" && el.props.className.includes("badge-retired"));
  const render = async (params: Record<string, string> = {}) => {
    const { default: Questions } = await import("@/app/admin/questions/page");
    return ((await outcome(() => Questions({ searchParams: Promise.resolve(params) }))) as { value: unknown }).value;
  };

  beforeEach(async () => {
    await w.rows("UPDATE questions SET retired_at = now(), retired_by = $2 WHERE id = $1", [q.P1, admin]);
  });

  it("the Hakimov gets the replace box (with each subject's retired count) and a button on every row", async () => {
    loginAs(admin);
    const page = await render({ subject: String(subj) });
    const box = findAll(page, named("RetireBox"));
    expect(box).toHaveLength(1);
    const subjects = box[0].props?.subjects as { id: number; name: string; retired: number }[];
    expect(subjects.find((s) => s.id === subj)).toMatchObject({ name: "Retire Subject", retired: 1 });
    expect(subjects.find((s) => s.id === other)?.retired).toBe(0);
    // one button per listed question (six in this subject), the retired one offering "Restore"
    const buttons = findAll(page, named("RetireRowButton"));
    expect(buttons.map((b) => b.props?.id).sort()).toEqual(Object.entries(q).filter(([k]) => !["OP", "OT"].includes(k)).map(([, id]) => id).sort());
    expect(buttons.find((b) => b.props?.id === q.P1)?.props?.retired).toBe(true);
    expect(buttons.find((b) => b.props?.id === q.P2)?.props?.retired).toBe(false);
    expect(badges(page)).toHaveLength(1);
    expect(flattenTree(page)).toContain("In use"); // the filter
  });

  it("a teacher sees the Retired badge and the filter, but no box and no buttons", async () => {
    loginAs(tA);
    const page = await render({ subject: String(subj) });
    expect(badges(page)).toHaveLength(1);
    expect(findAll(page, named("RetireBox"))).toHaveLength(0);
    expect(findAll(page, named("RetireRowButton"))).toHaveLength(0);
    expect(findAll(page, named("AssignBox"))).toHaveLength(0);
    const text = flattenTree(page);
    expect(text).toContain("In use");
    expect(text).toContain("Retired");
    expect(text).not.toContain("Restore");
  });

  it("the filter shows only retired or only in-use questions, for everyone", async () => {
    for (const who of [admin, tA]) {
      loginAs(who);
      const retiredOnly = flattenTree(await render({ subject: String(subj), retired: "retired" }));
      expect(retiredOnly).toContain("(a) [1], (b) [2]");
      expect(retiredOnly).not.toContain("Text version of part (a)");
      const inUse = flattenTree(await render({ subject: String(subj), retired: "active" }));
      expect(inUse).not.toContain("(a) [1], (b) [2]");
      expect(inUse).toContain("Text version of part (a)");
      // anything else is "all"
      const all = flattenTree(await render({ subject: String(subj), retired: "bogus" }));
      expect(all).toContain("(a) [1], (b) [2]");
      expect(all).toContain("Text version of part (a)");
    }
  });

  it("the assign box's 'current filtered list' follows the retired filter (hidden field and real count)", async () => {
    loginAs(admin);
    const page = await render({ subject: String(subj), retired: "retired" });
    const assign = findAll(page, named("AssignBox"));
    expect(assign).toHaveLength(1);
    expect(assign[0].props?.filters).toMatchObject({ subject: String(subj), retired: "retired" });
    expect(assign[0].props?.filteredTotal).toBe(1);
    expect(assign[0].props?.filterText).toContain("retired");
    expect(read("app/admin/questions/AssignBox.tsx")).toMatch(/name="f_retired"/);

    // and the action turns that hidden field into the same filter: only the one retired question matches
    const r = stateOfAssign(await outcome(() => assignQuestionsAction({}, form({ teacher_id: String(tA), scope: "filtered", step: "preview", f_subject: String(subj), f_retired: "retired" }))));
    expect(r.preview?.count).toBe(1);
    const inUse = stateOfAssign(await outcome(() => assignQuestionsAction({}, form({ teacher_id: String(tA), scope: "filtered", step: "preview", f_subject: String(subj), f_retired: "active" }))));
    expect(inUse.preview?.count).toBe(5);
    const junk = stateOfAssign(await outcome(() => assignQuestionsAction({}, form({ teacher_id: String(tA), scope: "filtered", step: "preview", f_subject: String(subj), f_retired: "x'; DROP TABLE questions;--" }))));
    expect(junk.preview?.count).toBe(6); // junk = no retired filter
  });

  it("the page code keeps to the rules: Hakimov-only pieces are gated on isAdmin, and the new client files only call the actions", () => {
    const page = read("app/admin/questions/page.tsx");
    expect(page).toMatch(/\{isAdmin && \(\s*<div className="card section">\s*<RetireBox/);
    expect(page).toMatch(/\{isAdmin && <RetireRowButton/);
    for (const f of ["app/admin/questions/RetireBox.tsx", "app/admin/questions/RetireRowButton.tsx"]) {
      const src = read(f);
      expect(src, f).toMatch(/^"use client"/);
      expect(src, f).not.toMatch(/from\s+["']@\/lib\/(admin|marking|db)/);
      expect(src, f).not.toMatch(/\bstyle=\{/);
    }
  });
});

type AssignResult = { error?: string; preview?: { count: number } };
function stateOfAssign(r: Awaited<ReturnType<typeof outcome>>): AssignResult {
  return r.kind === "ok" ? (r.value as AssignResult) : { error: `NOT RUN: ${JSON.stringify(r)}` };
}
