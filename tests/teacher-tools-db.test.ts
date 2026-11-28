// Job G (teacher tools) with the REAL guards (lib/auth.ts), real routes, pages and actions, real signed cookies, on a throw-away
// in-memory Postgres (tests/helpers/pglite.ts). Only the web framework layer is faked (cookies, redirect). The real Neon database
// is never touched.
//   1. CSV export of a class and of one student: staff only, every class for every approved teacher, injection-proof, no secrets
//   2. the printable class report: staff only, shows the numbers
//   3. bulk "keep AI mark": staff only, only flagged answers, never an overridden one, all-or-nothing, at most 100
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { flattenTree, loginAs, logout, outcome, resetRequest, seedWorld, SECRET_PATTERN, type World } from "./security/env";
import { keepAiMarkBulkAction, overrideMarkAction } from "@/app/actions/review";
import { MAX_BULK_KEEP } from "@/lib/admin/review";

let w: World;
let tA: number; // an approved teacher
let tPending: number;
const props = (id: string) => ({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });
const form = (ids: (string | number)[]) => {
  const f = new FormData();
  for (const id of ids) f.append("answer_id", String(id));
  return f;
};
const ok = <T,>(r: { kind: string; value?: T }): T => {
  if (r.kind !== "ok") throw new Error(`expected ok but got ${JSON.stringify(r)}`);
  return r.value as T;
};
/** The raw bytes of a response (Response.text() would hide a BOM) and the decoded text with the BOM kept. */
const bytesOf = async (res: Response) => new Uint8Array(await res.arrayBuffer());
const textOf = (bytes: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

async function newStudent(email: string, name: string, classId: number) {
  return (await w.rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ($1, $2, 'not-a-real-hash', 'student', $3) RETURNING id", [email, name, classId]))[0].id as number;
}
async function removeUsers(ids: number[]) {
  await w.rows("DELETE FROM users WHERE id = ANY($1)", [ids]); // test-only rows in the in-memory database
}
async function doneAttempt(studentId: number, total: number, max: number, doneAt = "2026-11-02T10:00:00Z") {
  return (await w.rows(
    "INSERT INTO attempts (user_id, subject_id, topic_id, level, status, total_mark, max_total, started_at, done_at) VALUES ($1, $2, $3, 'AS', 'done', $4, $5, $6::timestamptz, $6::timestamptz) RETURNING id",
    [studentId, w.subjectId, w.topicId, total, max, doneAt],
  ))[0].id as number;
}
/** A finished test with one answer; flagged = the AI was not sure (needs_review). */
async function answerOn(attemptId: number, flagged: boolean) {
  return (await w.rows(
    `INSERT INTO answers (attempt_id, question_id, answer_text, mark, feedback, needs_review, marked_by, review_reason, marked_at)
     VALUES ($1, $2, 'my answer', 2, 'AI feedback', $3, 'ai', 'REVIEWREASON-9f3b7a', now()) RETURNING id`,
    [attemptId, w.q.long, flagged],
  ))[0].id as number;
}
const flaggedAnswer = async (studentId: number) => answerOn(await doneAttempt(studentId, 2, 3), true);
const answerRow = async (id: number) => (await w.rows("SELECT mark, feedback, marked_by, needs_review, reviewed_by, reviewed_at, overridden_by FROM answers WHERE id = $1", [id]))[0];
const overrideForm = (answerId: number, mark: string, feedback: string) => {
  const f = new FormData();
  f.set("answer_id", String(answerId));
  f.set("mark", mark);
  f.set("feedback", feedback);
  return f;
};

beforeAll(async () => {
  w = await seedWorld();
  tA = (await w.rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ('terry@redteam.test', 'Terry', 'not-a-real-hash', 'teacher', 'approved') RETURNING id"))[0].id as number;
  tPending = (await w.rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ('pat@redteam.test', 'Pat', 'not-a-real-hash', 'teacher', 'pending') RETURNING id"))[0].id as number;
  // Alice (class A): two finished tests, one answer still flagged (so her numbers are provisional). Bob (class B): one finished test.
  const a1 = await doneAttempt(w.alice, 6, 10, "2026-11-01T10:00:00Z");
  await answerOn(a1, false);
  const a2 = await doneAttempt(w.alice, 9, 10, "2026-11-02T10:00:00Z");
  await answerOn(a2, true);
  await doneAttempt(w.bob, 5, 10, "2026-11-03T10:00:00Z");
}, 60_000);
beforeEach(() => resetRequest());

// =====================================================================================================================
describe("1. CSV export", () => {
  it("the class file: BOM, header, one row per student with the page's numbers, and the right download headers", async () => {
    const { GET } = await import("@/app/admin/classes/[id]/export/route");
    loginAs(w.adminId);
    const res = ok(await outcome(() => GET(new Request("http://localhost/x"), props(String(w.classA)))));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="year-12a-results-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(res.headers.get("Cache-Control")).toMatch(/no-store/);

    const bytes = await bytesOf(res);
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = textOf(bytes).slice(1).split("\r\n");
    expect(lines[0]).toBe("Student name,Email,Tests finished,Average %,Latest score %,Last activity,Provisional");
    // Alice: tests 60% and 90% -> average 75, latest 90, last activity 2026-11-02; one answer still flagged
    expect(lines[1]).toBe("Alice,alice@redteam.test,2,75,90,2026-11-02,yes");
    expect(lines[2]).toBe(""); // nothing else: Bob is in another class
  });

  it("an approved teacher can download EVERY class (not just one); a student with no tests still gets a row", async () => {
    const { GET } = await import("@/app/admin/classes/[id]/export/route");
    loginAs(tA);
    const b = textOf(await bytesOf(ok(await outcome(() => GET(new Request("http://localhost/x"), props(String(w.classB)))))));
    expect(b).toContain("Bob,bob@redteam.test,1,50,50,2026-11-03,no");
    const carl = await newStudent("carl@redteam.test", "Carl", w.classB);
    const b2 = textOf(await bytesOf(ok(await outcome(() => GET(new Request("http://localhost/x"), props(String(w.classB)))))));
    expect(b2).toContain("Carl,carl@redteam.test,0,,,"); // empty average / latest / activity, not 0 or "null"
    await removeUsers([carl]);
  });

  it("a name or email that is a spreadsheet formula is defused in the file", async () => {
    const { GET } = await import("@/app/admin/classes/[id]/export/route");
    const evil = await newStudent("@evil.test", '=HYPERLINK("http://evil.example","x")', w.classA);
    const evil2 = await newStudent("plus@evil.test", "+1+1", w.classA);
    const evil3 = await newStudent("minus@evil.test", "-2+3", w.classA);
    loginAs(w.adminId);
    const text = textOf(await bytesOf(ok(await outcome(() => GET(new Request("http://localhost/x"), props(String(w.classA)))))));
    expect(text).toContain(`"'=HYPERLINK(""http://evil.example"",""x"")",'@evil.test,`);
    expect(text).toContain("'+1+1,plus@evil.test,");
    expect(text).toContain("'-2+3,minus@evil.test,");
    // no line of the file may START with a formula character (every line begins with a name)
    for (const line of text.slice(1).split("\r\n").filter(Boolean)) expect(line, line).not.toMatch(/^[=+\-@]/);
    await removeUsers([evil, evil2, evil3]);
  });

  it("the student file: every attempt of that student only, with the page's columns", async () => {
    const { GET } = await import("@/app/admin/students/[id]/export/route");
    loginAs(tA);
    const res = ok(await outcome(() => GET(new Request("http://localhost/x"), props(String(w.alice)))));
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="alice-attempts-\d{4}-\d{2}-\d{2}\.csv"$/);
    const lines = textOf(await bytesOf(res)).slice(1).split("\r\n");
    expect(lines[0]).toBe("Student name,Email,Started,Subject,Topic,Level,Status,Score,Out of,Percent,Answers needing review");
    const rows = lines.slice(1).filter(Boolean);
    expect(rows.length).toBe(2);
    for (const r of rows) expect(r.startsWith("Alice,alice@redteam.test,")).toBe(true);
    expect(rows.some((r) => r.endsWith(",Computer Science,Binary,AS,Done,9,10,90,1"))).toBe(true); // the test with a flagged answer
    expect(rows.some((r) => r.endsWith(",Computer Science,Binary,AS,Done,6,10,60,0"))).toBe(true);
  });

  it("nothing secret is in either file: no password hash, scheme, review reason or audit detail", async () => {
    const { GET: classCsv } = await import("@/app/admin/classes/[id]/export/route");
    const { GET: studentCsv } = await import("@/app/admin/students/[id]/export/route");
    loginAs(w.adminId);
    // make an override so audit columns exist (for Dora, so Alice's numbers used by the other tests stay the same)
    const dora = await newStudent("dora@redteam.test", "Dora", w.classA);
    const answer = await flaggedAnswer(dora);
    await outcome(() => overrideMarkAction({}, overrideForm(answer, "1", "teacher words")));
    const files = [
      textOf(await bytesOf(ok(await outcome(() => classCsv(new Request("http://localhost/x"), props(String(w.classA))))))),
      textOf(await bytesOf(ok(await outcome(() => studentCsv(new Request("http://localhost/x"), props(String(dora))))))),
    ];
    expect(files[1]).toContain("Dora,dora@redteam.test,"); // the file is really Dora's attempts
    for (const text of files) {
      expect(text).not.toMatch(SECRET_PATTERN);
      expect(text).not.toMatch(/not-a-real-hash|password|SCHEMEPOINT|ACCEPTEDANSWER|original_|overridden|reviewed_|teacher words|AI feedback|my answer/i);
    }
  });

  it("not found: an unknown class, a made-up id, and an id that is not a student (a teacher, the Main Admin)", async () => {
    const { GET: classCsv } = await import("@/app/admin/classes/[id]/export/route");
    const { GET: studentCsv } = await import("@/app/admin/students/[id]/export/route");
    loginAs(w.adminId);
    for (const id of ["987654", "0", "-1", "abc", "1e3"]) {
      expect(ok(await outcome(() => classCsv(new Request("http://localhost/x"), props(id)))).status, `class ${id}`).toBe(404);
      expect(ok(await outcome(() => studentCsv(new Request("http://localhost/x"), props(id)))).status, `student ${id}`).toBe(404);
    }
    for (const notStudent of [tA, w.adminId]) expect(ok(await outcome(() => studentCsv(new Request("http://localhost/x"), props(String(notStudent))))).status).toBe(404);
  });

  it("a student, a logged-out visitor and an unapproved teacher cannot download anything (sent away, no data)", async () => {
    const { GET: classCsv } = await import("@/app/admin/classes/[id]/export/route");
    const { GET: studentCsv } = await import("@/app/admin/students/[id]/export/route");
    const attempts: [string, () => void][] = [
      ["a student", () => loginAs(w.alice)],
      ["another student", () => loginAs(w.bob)],
      ["a logged-out visitor", () => logout()],
      ["a waiting teacher", () => loginAs(tPending)],
    ];
    for (const [label, signIn] of attempts) {
      signIn();
      const c = await outcome(() => classCsv(new Request("http://localhost/x"), props(String(w.classA))));
      const s = await outcome(() => studentCsv(new Request("http://localhost/x"), props(String(w.alice))));
      expect(c.kind, `${label}: class file`).toBe("redirect");
      expect(s.kind, `${label}: student file`).toBe("redirect");
    }
  });

  it("the routes only answer GET (nothing can be changed through them)", async () => {
    for (const load of [() => import("@/app/admin/classes/[id]/export/route"), () => import("@/app/admin/students/[id]/export/route")]) {
      const mod = (await load()) as Record<string, unknown>;
      expect(Object.keys(mod).filter((k) => ["POST", "PUT", "PATCH", "DELETE"].includes(k))).toEqual([]);
      expect(typeof mod.GET).toBe("function");
    }
  });
});

// =====================================================================================================================
describe("2. the printable class report", () => {
  it("shows the class average, the chart and every student for the Main Admin and for any approved teacher", async () => {
    const { default: Print } = await import("@/app/admin/classes/[id]/print/page");
    for (const id of [w.adminId, tA]) {
      loginAs(id);
      for (const [classId, mustHave] of [[w.classA, ["Year 12A", "Alice", "75%"]], [w.classB, ["Year 12B", "Bob", "50%"]]] as const) {
        const tree = ok(await outcome(() => Print(props(String(classId)))));
        const text = flattenTree(tree);
        for (const must of mustHave) expect(text, `${classId}: ${must}`).toContain(must);
        expect(text).not.toMatch(SECRET_PATTERN);
        expect(text).not.toMatch(/not-a-real-hash/);
      }
    }
  });

  it("an unknown class is 'not found'; a student, a logged-out visitor and a waiting teacher are sent away", async () => {
    const { default: Print } = await import("@/app/admin/classes/[id]/print/page");
    loginAs(w.adminId);
    expect((await outcome(() => Print(props("987654")))).kind).toBe("notfound");
    expect((await outcome(() => Print(props("abc")))).kind).toBe("notfound");
    for (const signIn of [() => loginAs(w.alice), () => logout(), () => loginAs(tPending)]) {
      signIn();
      expect((await outcome(() => Print(props(String(w.classA))))).kind).toBe("redirect");
    }
  });
});

// =====================================================================================================================
describe("3. bulk 'keep AI mark'", () => {
  it("keeps the AI mark for every ticked answer: flag off, mark and feedback unchanged, reviewed_by / reviewed_at recorded", async () => {
    const ids = [await flaggedAnswer(w.alice), await flaggedAnswer(w.alice), await flaggedAnswer(w.bob)];
    const before = await Promise.all(ids.map(answerRow));
    loginAs(tA);
    const result = ok(await outcome(() => keepAiMarkBulkAction({}, form(ids))));
    expect(result).toEqual({ done: expect.stringMatching(/kept for 3 answers/) });
    for (const [i, id] of ids.entries()) {
      const after = await answerRow(id);
      expect(after.needs_review).toBe(false);
      expect(after.reviewed_by).toBe(tA);
      expect(after.reviewed_at).not.toBeNull();
      expect(after.mark).toBe(before[i].mark);
      expect(after.feedback).toBe(before[i].feedback);
      expect(after.marked_by).toBe("ai");
      expect(after.overridden_by).toBeNull();
    }
  });

  it("the same answer ticked twice counts once", async () => {
    const id = await flaggedAnswer(w.alice);
    loginAs(w.adminId);
    expect(ok(await outcome(() => keepAiMarkBulkAction({}, form([id, id, id]))))).toEqual({ done: expect.stringMatching(/kept for 1 answer\./) });
    expect((await answerRow(id)).reviewed_by).toBe(w.adminId);
  });

  it("only answers that are flagged: an unflagged answer in the batch refuses the WHOLE batch, nothing changes (atomic)", async () => {
    const flagged1 = await flaggedAnswer(w.alice);
    const flagged2 = await flaggedAnswer(w.bob);
    const plain = await answerOn(await doneAttempt(w.alice, 3, 3), false); // never flagged
    const before = await Promise.all([flagged1, flagged2, plain].map(answerRow));
    loginAs(tA);
    // the bad one is LAST, so the first two were already updated inside the transaction when it was found: they must be rolled back
    const result = ok(await outcome(() => keepAiMarkBulkAction({}, form([flagged1, flagged2, plain]))));
    expect(result).toEqual({ error: expect.stringMatching(/Nothing was changed/) });
    expect(await Promise.all([flagged1, flagged2, plain].map(answerRow))).toEqual(before);
    expect((await answerRow(flagged1)).needs_review).toBe(true);
    expect((await answerRow(flagged1)).reviewed_by).toBeNull();
  });

  it("a made-up id in the batch changes nothing at all", async () => {
    const real = await flaggedAnswer(w.alice);
    loginAs(tA);
    expect(ok(await outcome(() => keepAiMarkBulkAction({}, form([real, 99999999])))).error).toBeTruthy();
    expect((await answerRow(real)).needs_review).toBe(true);
  });

  it("an answer the teacher has overridden is never touched (even if it was somehow flagged again)", async () => {
    const id = await flaggedAnswer(w.alice);
    loginAs(w.adminId);
    expect(ok(await outcome(() => overrideMarkAction({}, overrideForm(id, "3", "my own feedback"))))).toEqual({ done: expect.any(String) });
    const overridden = await answerRow(id);
    expect(overridden).toMatchObject({ mark: 3, marked_by: "teacher", needs_review: false, overridden_by: w.adminId });

    // 1. in a batch (it is not flagged any more) the batch is refused and nothing changes
    const other = await flaggedAnswer(w.bob);
    expect(ok(await outcome(() => keepAiMarkBulkAction({}, form([other, id])))).error).toBeTruthy();
    expect((await answerRow(other)).needs_review).toBe(true);
    expect(await answerRow(id)).toEqual(overridden);

    // 2. even if the flag is forced back on, the bulk action still leaves the overridden answer alone
    await w.rows("UPDATE answers SET needs_review = true WHERE id = $1", [id]);
    expect(ok(await outcome(() => keepAiMarkBulkAction({}, form([id])))).error).toBeTruthy();
    expect(await answerRow(id)).toMatchObject({ mark: 3, marked_by: "teacher", needs_review: true, reviewed_by: null, overridden_by: w.adminId });
  });

  it("at most 100 per call: 101 are refused (nothing changes), exactly 100 work", async () => {
    expect(MAX_BULK_KEEP).toBe(100);
    const student = await newStudent("many@redteam.test", "Many", w.classA);
    const ids: number[] = [];
    for (let i = 0; i < 101; i++) ids.push(await flaggedAnswer(student));
    loginAs(tA);

    const tooMany = ok(await outcome(() => keepAiMarkBulkAction({}, form(ids))));
    expect(tooMany).toEqual({ error: expect.stringMatching(/at most 100/) });
    expect((await w.rows("SELECT count(*)::int AS n FROM answers WHERE id = ANY($1) AND needs_review", [ids]))[0].n).toBe(101);

    const exactly = ok(await outcome(() => keepAiMarkBulkAction({}, form(ids.slice(0, 100)))));
    expect(exactly).toEqual({ done: expect.stringMatching(/kept for 100 answers/) });
    expect((await w.rows("SELECT count(*)::int AS n FROM answers WHERE id = ANY($1) AND needs_review", [ids]))[0].n).toBe(1);
  });

  it("nothing ticked, or junk ids, give a plain message and change nothing", async () => {
    const id = await flaggedAnswer(w.alice);
    loginAs(tA);
    expect(ok(await outcome(() => keepAiMarkBulkAction({}, form([])))).error).toMatch(/at least one/i);
    for (const junk of [["abc"], ["0"], ["-5"], ["1.5"], ["99999999999999"], [""], [id, "NaN"]]) {
      expect(ok(await outcome(() => keepAiMarkBulkAction({}, form(junk)))).error, JSON.stringify(junk)).toBeTruthy();
    }
    expect((await answerRow(id)).needs_review).toBe(true);
  });

  it("a student, a logged-out visitor and a waiting teacher are sent away and change nothing", async () => {
    const id = await flaggedAnswer(w.alice);
    for (const [label, signIn] of [["student", () => loginAs(w.alice)], ["logged out", () => logout()], ["waiting teacher", () => loginAs(tPending)]] as const) {
      signIn();
      expect((await outcome(() => keepAiMarkBulkAction({}, form([id])))).kind, label).toBe("redirect");
    }
    expect((await answerRow(id)).needs_review).toBe(true);
    expect((await answerRow(id)).reviewed_by).toBeNull();
  });

  it("the review page shows a tick box per answer, tied to the bulk form", async () => {
    const { default: Review } = await import("@/app/admin/review/page");
    loginAs(tA);
    const text = flattenTree(ok(await outcome(() => Review({ searchParams: Promise.resolve({}) }))));
    expect(text).toContain("bulk-keep-form");
    expect(text).toContain("answer_id");
    expect(text).not.toMatch(/ACCEPTEDANSWER-|SCHEMEPOINT-/);
  });
});
