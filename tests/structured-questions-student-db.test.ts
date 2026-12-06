// fill_blank and match, the STUDENT screens end to end, on an in-memory Postgres (tests/helpers/pglite.ts).
// The real Neon database is never touched and the AI is never called (a constructor that throws stands in for the SDK).
//
// Journey per type: import by CSV -> start -> test page -> autosave (stale save ignored, bad payloads refused, someone else's
// attempt = not found) -> Finish (marked by code) -> results page and status route -> the teacher's page. Along the way everything
// a student can receive is searched for the accepted answers (distinctive "zz..." words) and the scheme's JSON keys.
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { testAdmin } from "./helpers/test-admin";

const auth = vi.hoisted(() => ({ user: null as null | { id: number; role: "student" | "admin" | "teacher" } }));
const meter = vi.hoisted(() => ({ queries: 0 }));

vi.mock("@/lib/db", async () => {
  const real = await (await import("./helpers/pglite")).createMemoryDbModule();
  return {
    ...real,
    query: async (text: string, params: unknown[] = []) => {
      meter.queries++;
      return real.query(text, params);
    },
  };
});
vi.mock("@/lib/auth", () => {
  const student = async () => {
    if (!auth.user) throw new Error("REDIRECT:/login");
    if (auth.user.role !== "student") throw new Error("REDIRECT:/admin");
    return auth.user;
  };
  const staff = async () => {
    if (!auth.user) throw new Error("REDIRECT:/login");
    if (auth.user.role === "student") throw new Error("REDIRECT:/dashboard");
    return auth.user;
  };
  return { getCurrentUser: async () => auth.user, getActiveUser: async () => auth.user, requireStudent: student, requireStaff: staff, requireAdmin: staff };
});
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// The AI must never be reached by these question types: constructing the client would fail the test.
vi.mock("@/components/Avatar", async () => (await import("./helpers/sync-avatar")).syncAvatarModule()); // async component: renderToStaticMarkup cannot wait for it
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    constructor() {
      throw new Error("the AI must not be used for fill_blank / match");
    }
  },
}));

import { memoryDb } from "./helpers/pglite";
import { finishAttemptAction, saveAnswerAction } from "@/app/actions/attempts";
import { GET as statusRoute } from "@/app/api/attempts/[id]/status/route";
import AttemptReviewPage from "@/app/admin/attempts/[id]/page";
import ResultsPage from "@/app/test/[attemptId]/results/page";
import TestPage from "@/app/test/[attemptId]/page";
import { importQuestions } from "@/lib/admin/questions";
import { parseQuestionCsv } from "@/lib/admin/question-validation";
import { createSubject } from "@/lib/admin/subjects";
import { getResultsForUser, getTestForUser, saveAnswer, startOrResumeAttempt } from "@/lib/student/attempts";
import { listSubjectCards } from "@/lib/student/catalog";

// Accepted answers: these words must NEVER appear in anything a student receives.
const ACCEPTED = ["zzpascal", "zzpa", "zznewton", "zzjoule", "zzj", "zzkilogram"];

const CSV = [
  "topic,level,type,question,max_marks,marking_scheme,options,correct_answer,blanks,items",
  'Units,AS,fill_blank,"Pressure is {{1}}, force is {{2}}, energy is {{3}}.",4,,,,"zzpascal|zzpa @2\nzznewton\nzzjoule|zzj",',
  'Units,AS,match,Match quantity to unit.,4,,"newton\njoule\npascal\nwatt","1=C\n2=B @2\n3=A",,"Pressure\nEnergy\nForce"',
  'Mass,AS,fill_blank,{{1}} is the SI unit of mass.,1,,,,zzkilogram,',
].join("\n");

let db: Awaited<ReturnType<typeof memoryDb>>;
let subjectId: number;
let unitsId: number;
let classId: number;
let n = 0;
const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;
const idOf = async (text: string) => (await rows("SELECT id FROM questions WHERE text = $1", [text]))[0].id as number;
const FILL = "Pressure is {{1}}, force is {{2}}, energy is {{3}}.";
const MATCH = "Match quantity to unit.";

async function newStudent(): Promise<number> {
  n++;
  return (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ($1,$2,'x','student',$3) RETURNING id", [`s${n}@test.invalid`, `Student ${n}`, classId]))[0].id as number;
}
const asStudent = (id: number) => void (auth.user = { id, role: "student" });

async function startUnits(studentId: number): Promise<number> {
  const r = await startOrResumeAttempt(studentId, unitsId, "AS");
  if (!r.ok) throw new Error("could not start");
  return r.attemptId;
}

/** Every key name anywhere inside a value. */
function allKeys(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => allKeys(v, found));
  else if (value && typeof value === "object" && !(value instanceof Date)) {
    for (const [k, v] of Object.entries(value)) {
      found.add(k);
      allKeys(v, found);
    }
  }
  return found;
}

/** Fail if the text holds an accepted answer or a scheme-only key name. */
function expectNoScheme(text: string) {
  const lower = text.toLowerCase();
  for (const word of ACCEPTED) expect(lower, `"${word}" leaked`).not.toContain(word);
  expect(text).not.toMatch(/"blanks"|"pairs"|"accepted"|"correct_option"|mark_schemes/);
}

beforeAll(async () => {
  db = await memoryDb();
  classId = (await rows("INSERT INTO classes (name) VALUES ('12A') RETURNING id"))[0].id as number;
  await createSubject("Physics");
  subjectId = (await rows("SELECT id FROM subjects WHERE name = 'Physics'"))[0].id as number;
  const parsed = parseQuestionCsv(CSV, "Physics");
  expect(parsed.errors).toEqual([]);
  await importQuestions(subjectId, parsed.questions, await testAdmin());
  unitsId = (await rows("SELECT id FROM topics WHERE name = 'Units'"))[0].id as number;
});

describe("the new types appear in the catalogue now", () => {
  it("both topics are counted and can be started", async () => {
    expect(await listSubjectCards()).toEqual([{ id: subjectId, name: "Physics", topics: 2, questions: 3 }]);
    const s = await newStudent();
    expect((await startOrResumeAttempt(s, unitsId, null)).ok).toBe(true);
    const mass = (await rows("SELECT id FROM topics WHERE name = 'Mass'"))[0].id as number;
    expect((await startOrResumeAttempt(s, mass, null)).ok).toBe(true);
  });
});

describe("the test page", () => {
  it("gives the student only the safe fields (blank count, items, choices) and draws the right boxes", async () => {
    const s = await newStudent();
    const attemptId = await startUnits(s);
    asStudent(s);

    const test = await getTestForUser(attemptId, s);
    const fill = test!.questions.find((q) => q.type === "fill_blank")!;
    const match = test!.questions.find((q) => q.type === "match")!;
    expect(fill.blankCount).toBe(3);
    expect(fill.items).toBeNull();
    expect(match.items).toEqual(["Pressure", "Energy", "Force"]);
    expect(match.options).toEqual(["newton", "joule", "pascal", "watt"]);
    const keys = [...allKeys(test)];
    expect(keys.filter((k) => /blanks|pairs|accepted|correct|scheme|awarded/i.test(k))).toEqual([]);

    const html = renderToStaticMarkup(await TestPage({ params: Promise.resolve({ attemptId: String(attemptId) }), searchParams: Promise.resolve({}) }));
    expectNoScheme(html);
    // fill_blank: one box per blank, labelled, readable by the 4 s DOM check (data-qid + data-part).
    for (const k of [1, 2, 3]) expect(html).toContain(`aria-label="Blank ${k} of 3"`);
    expect(html).toContain(`data-qid="${fill.id}" data-part="2"`);
    expect(html).toContain("Pressure is ");
    expect(html).not.toContain("{{1}}"); // the markers are replaced by boxes
    // match: a real radio group per item, named per question + item, and the lettered legend.
    for (const k of [0, 1, 2]) expect(html).toContain(`name="q${match.id}-item${k}"`);
    expect(html).toContain(`aria-label="Item 3: choice D"`);
    expect(html).toContain("1. Pressure");
    expect(html).toContain("watt</li>");
  });

  it("question text is never treated as HTML", async () => {
    const topic = (await rows("INSERT INTO topics (subject_id, name) VALUES ($1, 'Xss') RETURNING id", [subjectId]))[0].id as number;
    await rows("INSERT INTO questions (topic_id, level, type, text, max_marks, blank_count) VALUES ($1,'AS','fill_blank','<img src=x onerror=alert(1)> {{1}}',1,1)", [topic]);
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, topic, "AS");
    if (!r.ok) throw new Error("no attempt");
    asStudent(s);
    const html = renderToStaticMarkup(await TestPage({ params: Promise.resolve({ attemptId: String(r.attemptId) }), searchParams: Promise.resolve({}) }));
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

describe("autosave", () => {
  it("saves a good answer in ONE query (same as the other types), and keeps it for the page", async () => {
    const s = await newStudent();
    const attemptId = await startUnits(s);
    const fillId = await idOf(FILL);
    meter.queries = 0;
    expect(await saveAnswer(s, attemptId, fillId, '["zz","x","y"]', 10)).toBe("saved");
    expect(meter.queries).toBe(1);
    const matchId = await idOf(MATCH);
    meter.queries = 0;
    expect(await saveAnswer(s, attemptId, matchId, "[2,null,0]", 11)).toBe("saved");
    expect(meter.queries).toBe(1);
    const test = await getTestForUser(attemptId, s);
    expect(test!.questions.find((q) => q.id === fillId)!.answer).toBe('["zz","x","y"]');
    expect(test!.questions.find((q) => q.id === matchId)!.answer).toBe("[2,null,0]");
    // An empty text is allowed (nothing answered).
    expect(await saveAnswer(s, attemptId, fillId, "", 12)).toBe("saved");
  });

  it("a late, older save is ignored (the newer text stays)", async () => {
    const s = await newStudent();
    const attemptId = await startUnits(s);
    const fillId = await idOf(FILL);
    asStudent(s);
    expect(await saveAnswerAction(attemptId, fillId, '["new","",""]', 200)).toEqual({ ok: true });
    expect(await saveAnswerAction(attemptId, fillId, '["old","",""]', 100)).toEqual({ ok: true }); // stale: nothing lost, nothing changed
    expect((await rows("SELECT answer_text FROM answers WHERE attempt_id = $1 AND question_id = $2", [attemptId, fillId]))[0].answer_text).toBe('["new","",""]');
  });

  it("refuses payloads that do not fit the question", async () => {
    const s = await newStudent();
    const attemptId = await startUnits(s);
    const fillId = await idOf(FILL); // 3 blanks
    const matchId = await idOf(MATCH); // 3 items, 4 choices
    let seq = 1000;
    const save = (q: number, text: string) => saveAnswer(s, attemptId, q, text, seq++);

    for (const bad of [
      "plain text", // not JSON
      '["a","b"]', // too few blanks
      '["a","b","c","d"]', // too many blanks
      "[]",
      '["a",1,"c"]', // a number in a text answer
      '["a",null,"c"]', // null is for match only
      JSON.stringify(["a", "b", "x".repeat(201)]), // one blank too long
      '{"0":"a"}', // not a list
      "[[\"a\"],\"b\",\"c\"]", // nested list
    ]) {
      expect(await save(fillId, bad), `fill_blank ${bad.slice(0, 30)}`).toBe("invalid");
    }
    for (const bad of [
      "plain text",
      "[0,1]", // too few items
      "[0,1,2,3]", // too many items
      "[0,1,4]", // choice 4 does not exist (only A..D)
      "[0,1,99]",
      "[0,1,-1]",
      "[0,1,1.5]",
      '["0","1","2"]', // texts
      '[0,"x",2]',
      "[true,false,null]",
      '{"a":1}',
    ]) {
      expect(await save(matchId, bad), `match ${bad}`).toBe("invalid");
    }
    // Two items may pick the same letter; null = unanswered; the last choice is allowed.
    expect(await save(matchId, "[3,3,null]")).toBe("saved");
    // A huge payload is refused.
    expect(await save(fillId, JSON.stringify(Array(3).fill("x".repeat(100_000))))).toBe("invalid");
    // The stored answers were never touched by any refused save.
    expect((await rows("SELECT answer_text FROM answers WHERE attempt_id = $1 AND question_id = $2", [attemptId, fillId]))[0].answer_text).toBe("");
  });

  it("a JSON list is not accepted for a short question's rules either way (other types keep their own rules)", async () => {
    // fill_blank text for a question that is not fill_blank: stays plain text for long/short (unchanged behaviour).
    const topic = (await rows("INSERT INTO topics (subject_id, name) VALUES ($1, 'Plain') RETURNING id", [subjectId]))[0].id as number;
    const q = (await rows("INSERT INTO questions (topic_id, level, type, text, max_marks) VALUES ($1,'AS','long','Explain.',2) RETURNING id", [topic]))[0].id as number;
    const s = await newStudent();
    const r = await startOrResumeAttempt(s, topic, "AS");
    if (!r.ok) throw new Error("no attempt");
    expect(await saveAnswer(s, r.attemptId, q, '["a list that is also a fine essay"]', 5)).toBe("saved");
  });

  it("someone else's attempt is 'not found', and a question that is not in the attempt saves nothing", async () => {
    const owner = await newStudent();
    const other = await newStudent();
    const attemptId = await startUnits(owner);
    const fillId = await idOf(FILL);
    asStudent(other);
    expect(await saveAnswer(other, attemptId, fillId, '["a","b","c"]', 5)).toBe("not_found");
    expect(await saveAnswerAction(attemptId, fillId, '["a","b","c"]', 5)).toEqual({ ok: false, reason: "not_found" });
    asStudent(owner);
    const massQuestion = await idOf("{{1}} is the SI unit of mass.");
    expect(await saveAnswer(owner, attemptId, massQuestion, '["a"]', 5)).toBe("invalid"); // different topic: not in this attempt, nothing is saved
    expect((await rows("SELECT answer_text FROM answers WHERE attempt_id = $1 AND question_id = $2", [attemptId, fillId]))[0].answer_text).toBe("");
  });

  it("nothing can be saved after Finish", async () => {
    const s = await newStudent();
    const attemptId = await startUnits(s);
    asStudent(s);
    await finishAttemptAction(attemptId);
    expect(await saveAnswer(s, attemptId, await idOf(FILL), '["a","b","c"]', 9999999999)).toBe("finished");
  });
});

describe("finish, results and the status route (marked by code, no AI)", () => {
  async function finishedAttempt(fill: string, match: string): Promise<{ studentId: number; attemptId: number }> {
    const s = await newStudent();
    const attemptId = await startUnits(s);
    asStudent(s);
    expect(await saveAnswer(s, attemptId, await idOf(FILL), fill, 10)).toBe("saved");
    expect(await saveAnswer(s, attemptId, await idOf(MATCH), match, 11)).toBe("saved");
    const result = await finishAttemptAction(attemptId);
    expect(result).toEqual({ ok: true, path: `/test/${attemptId}/results` });
    return { studentId: s, attemptId };
  }
  const resultsHtml = async (attemptId: number) => renderToStaticMarkup(await ResultsPage({ params: Promise.resolve({ attemptId: String(attemptId) }) }));

  it("marks per blank and per pair by code and finishes straight away", async () => {
    // blank 1 right via an alternative (2 marks), blank 2 wrong, blank 3 empty; match: Pressure -> C right (1), Energy -> A wrong, Force unanswered.
    const { studentId, attemptId } = await finishedAttempt('[" ZzPa ","wrong",""]', "[2,0,null]");
    const attempt = (await rows("SELECT status, total_mark, max_total FROM attempts WHERE id = $1", [attemptId]))[0];
    expect(attempt).toEqual({ status: "done", total_mark: 3, max_total: 8 });
    const answers = await rows("SELECT q.type, ans.mark, ans.marked_by, ans.feedback, ans.needs_review FROM answers ans JOIN questions q ON q.id = ans.question_id WHERE ans.attempt_id = $1 ORDER BY q.type", [attemptId]);
    expect(answers).toEqual([
      { type: "fill_blank", mark: 2, marked_by: "code", feedback: null, needs_review: false },
      { type: "match", mark: 1, marked_by: "code", feedback: null, needs_review: false },
    ]);
    expect(studentId).toBeGreaterThan(0);
  });

  it("full marks", async () => {
    const { attemptId } = await finishedAttempt('["zzpa","zznewton","ZZJ"]', "[2,1,0]");
    expect((await rows("SELECT total_mark, max_total FROM attempts WHERE id = $1", [attemptId]))[0]).toEqual({ total_mark: 8, max_total: 8 });
  });

  it("the results page shows the student's own entries and the mark, and nothing from the scheme", async () => {
    const { studentId, attemptId } = await finishedAttempt('[" ZzPa ","wrong",""]', "[2,0,null]");
    asStudent(studentId);
    const html = await resultsHtml(attemptId);
    expect(html).toContain("1. ZzPa"); // (describeFillAnswer shows the text as typed)
    expect(html).toContain("2. wrong");
    expect(html).toContain("3. (left empty)");
    expect(html).toContain("Item 1 (Pressure) → C. pascal");
    expect(html).toContain("Item 2 (Energy) → A. newton");
    expect(html).toContain("Item 3 (Force) → no answer");
    expect(html).toContain("2 / 4"); // the question's mark
    expect(html).toContain("1 / 4");
    expect(html).toContain("3 / 8"); // the total
    expect(html).toContain("(1) ______"); // blanks drawn as a line, not {{1}}
    // No per-blank ticks and no correct pairs: only the totals. (The student's own typed text is not a leak.)
    expect(html).not.toMatch(/accepted|correct answer|correct pair/i);
    expect(html).not.toContain("zzpascal");
    expect(html).not.toContain("zznewton");
    expect(html).not.toContain("zzjoule");
    expect(html).not.toContain("zzkilogram");
  });

  it("the results page tolerates damaged saved answers", async () => {
    const { studentId, attemptId } = await finishedAttempt('["a","b","c"]', "[0,0,0]");
    await rows("UPDATE answers SET answer_text = '{{not json' WHERE attempt_id = $1", [attemptId]);
    asStudent(studentId);
    const html = await resultsHtml(attemptId);
    expect(html).toContain("No answer");
    await rows("UPDATE answers SET answer_text = '[1,{\"x\":2},\"s\",true]' WHERE attempt_id = $1", [attemptId]);
    expect(await resultsHtml(attemptId)).toContain("Item 1 (Pressure)");
  });

  it("everything a student receives (test data, results data, status route, pages) holds none of the scheme", async () => {
    const { studentId, attemptId } = await finishedAttempt('["wrong","wrong","wrong"]', "[3,3,3]");
    asStudent(studentId);
    const results = await getResultsForUser(attemptId, studentId);
    const keys = [...allKeys(results)];
    expect(keys.filter((k) => /blanks|pairs|accepted|correct|scheme|awarded|review|original|overridden/i.test(k.replace("needsReview", "")))).toEqual([]);
    expectNoScheme(JSON.stringify(results));
    const status = await statusRoute(new Request("http://x"), { params: Promise.resolve({ id: String(attemptId) }) });
    expect(await status.json()).toEqual({ status: "done" });
    expectNoScheme(await resultsHtml(attemptId));
    // The attempt is finished: the test page sends the student to the results (and renders nothing else).
    await expect(TestPage({ params: Promise.resolve({ attemptId: String(attemptId) }), searchParams: Promise.resolve({}) })).rejects.toThrow(`REDIRECT:/test/${attemptId}/results`);
  });

  it("another student cannot open the results or the status of this attempt", async () => {
    const { attemptId } = await finishedAttempt('["a","b","c"]', "[0,0,0]");
    const other = await newStudent();
    asStudent(other);
    await expect(resultsHtml(attemptId)).rejects.toThrow("NOT_FOUND");
    const status = await statusRoute(new Request("http://x"), { params: Promise.resolve({ id: String(attemptId) }) });
    expect(status.status).toBe(404);
  });
});

describe("the teacher's page", () => {
  it("shows the student's entries WITH the official answers, to staff only", async () => {
    const s = await newStudent();
    const attemptId = await startUnits(s);
    asStudent(s);
    await saveAnswer(s, attemptId, await idOf(FILL), '["zzpa","wrong",""]', 10);
    await saveAnswer(s, attemptId, await idOf(MATCH), "[2,0,null]", 11);
    await finishAttemptAction(attemptId);

    // A student is sent away from the page.
    await expect(AttemptReviewPage({ params: Promise.resolve({ id: String(attemptId) }) })).rejects.toThrow("REDIRECT");

    auth.user = { id: 999, role: "teacher" };
    const html = renderToStaticMarkup(await AttemptReviewPage({ params: Promise.resolve({ id: String(attemptId) }) }));
    expect(html).toContain("✓ zzpa"); // blank 1 right
    expect(html).toContain("✗ wrong"); // blank 2 wrong
    expect(html).toContain("(left empty)");
    expect(html).toContain("accepted: &quot;zzpascal&quot;, &quot;zzpa&quot; (2 marks)");
    expect(html).toContain("zzjoule");
    expect(html).toContain("Accepted answers per blank");
    expect(html).toContain("Correct pairs:"); // the scheme box
    expect(html).toContain("correct: C. pascal (1 mark)"); // beside the entry
    expect(html).toContain("Item 2 (Energy) → A. newton");
    expect(html).toContain("marked by code");
    expect(html).not.toContain("No marking scheme is stored");
  });
});
