// Picture multiple choice, end to end on the in-memory Postgres (the real Neon database is never touched):
//   the admin importer (check / import / re-upload / refusals, all-or-nothing), the student's test page (four buttons A-D, no correct
//   letter anywhere), autosave, instant marking at Finish (also while teachers check everything else), the picture route (login
//   required), and the teacher's pages. The AI is never used.
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { testAdmin } from "./helpers/test-admin";

process.env.MARKING_MODE = "teacher";

const auth = vi.hoisted(() => ({ user: null as null | { id: number; role: "student" | "admin" | "teacher" } }));

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("@/lib/auth", () => {
  const student = async () => {
    if (!auth.user) throw new Error("REDIRECT:/login");
    if (auth.user.role !== "student") throw new Error("REDIRECT:/admin");
    return auth.user;
  };
  const admin = async () => {
    if (!auth.user) throw new Error("REDIRECT:/login");
    if (auth.user.role !== "admin") throw new Error("REDIRECT:/dashboard");
    return auth.user;
  };
  const staff = async () => {
    if (!auth.user) throw new Error("REDIRECT:/login");
    if (auth.user.role === "student") throw new Error("REDIRECT:/dashboard");
    return auth.user;
  };
  return { getCurrentUser: async () => auth.user, getActiveUser: async () => auth.user, requireStudent: student, requireStaff: staff, requireAdmin: admin };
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
vi.mock("@/components/Avatar", async () => (await import("./helpers/sync-avatar")).syncAvatarModule());
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    constructor() {
      throw new Error("the AI must not be used for picture multiple choice");
    }
  },
}));

import { memoryDb } from "./helpers/pglite";
import { finishAttemptAction, saveAnswerAction } from "@/app/actions/attempts";
import { updateQuestionAction } from "@/app/actions/questions";
import AttemptReviewPage from "@/app/admin/attempts/[id]/page";
import EditQuestionPage from "@/app/admin/questions/[id]/edit/page";
import { POST as importRoute, GET as importGet } from "@/app/admin/questions/import-picture-mcq/upload/route";
import ImportPage from "@/app/admin/questions/import-picture-mcq/page";
import { GET as imageRoute } from "@/app/api/question-images/[id]/route";
import ResultsPage from "@/app/test/[attemptId]/results/page";
import TestPage from "@/app/test/[attemptId]/page";
import { getResultsForUser, getTestForUser, saveAnswer, sendAnswer, startOrResumeAttempt } from "@/lib/student/attempts";
import { listSubjectCards } from "@/lib/student/catalog";
import { markByCode } from "@/lib/marking/mark-by-code";

let db: Awaited<ReturnType<typeof memoryDb>>;
let admin: { id: number; role: "admin" };
let subjectId: number;
let classId: number;
let n = 0;
let seq = 0;
const rows = async (sql: string, params: unknown[] = []) => (await db.run(sql, params)).rows;
const count = async (table: string, where = "true") => ((await rows(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`))[0].n as number);

async function noise(seed: number, width = 320, height = 120): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  let s = seed;
  for (let i = 0; i < raw.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    raw[i] = s >> 16;
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).webp().toBuffer();
}

const LABELS = ["May/June 2020 · Paper 11 · Question 12", "May/June 2020 · Paper 12 · Question 13", "Oct/Nov 2020 · Paper 11 · Question 14", "Oct/Nov 2020 · Paper 12 · Question 2"];
const LETTERS = ["A", "B", "C", "D"];

async function packJson(letters = LETTERS, seedOffset = 0, topic = "3 Enzymes"): Promise<string> {
  const questions = [];
  for (let i = 0; i < 4; i++) {
    const img = await noise(100 + i + seedOffset);
    questions.push({ topic, level: "AS", source_label: LABELS[i], paper: "9700_s20_qp_11", question_number: 12 + i, serial: 461 + i, answer: letters[i], image_type: "image/webp", image_base64: img.toString("base64") });
  }
  return JSON.stringify({ format: "picture-mcq-pack", version: 1, questions });
}

function uploadRequest(body: string | null, fields: Record<string, string> = {}, headers: Record<string, string> = {}): Request {
  const form = new FormData();
  form.set("subject_id", String(fields.subject_id ?? subjectId));
  form.set("mode", fields.mode ?? "import");
  if (body !== null) form.set("file", new File([body], "enzymes.pack.json", { type: "application/json" }));
  return new Request("http://localhost:3000/admin/questions/import-picture-mcq/upload", { method: "POST", body: form, headers: { host: "localhost:3000", ...headers } });
}
const asAdmin = () => void (auth.user = admin);
const asStudent = (id: number) => void (auth.user = { id, role: "student" });
async function newStudent(): Promise<number> {
  n++;
  return (await rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ($1,$2,'x','student',$3) RETURNING id", [`s${n}@test.invalid`, `Student ${n}`, classId]))[0].id as number;
}
const topicId = async () => (await rows("SELECT id FROM topics WHERE name = '3 Enzymes'"))[0].id as number;
const qid = async (label: string) => (await rows("SELECT id FROM questions WHERE text = $1", [label]))[0].id as number;
async function startTest(student: number): Promise<number> {
  const r = await startOrResumeAttempt(student, await topicId(), "AS");
  if (!r.ok) throw new Error("could not start");
  return r.attemptId;
}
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

beforeAll(async () => {
  db = await memoryDb();
  admin = await testAdmin();
  classId = (await rows("INSERT INTO classes (name) VALUES ('12A') RETURNING id"))[0].id as number;
  subjectId = (await rows("INSERT INTO subjects (name) VALUES ('Biology') RETURNING id"))[0].id as number;
}, 60_000);
afterEach(() => {
  auth.user = null;
  process.env.MARKING_MODE = "teacher";
});

describe("the importer (Hakimov only)", () => {
  it("'Check the file' saves nothing but says what would happen", async () => {
    asAdmin();
    const res = await importRoute(uploadRequest(await packJson(), { mode: "check" }));
    const body = await res.json();
    expect(body.summary).toMatchObject({ checkOnly: true, created: 4, updated: 0, newTopics: 1, total: 4, subject: "Biology", letters: { A: 1, B: 1, C: 1, D: 1 } });
    expect(await count("questions")).toBe(0);
    expect(await count("topics")).toBe(0);
    expect(await count("question_images")).toBe(0);
    expect(await count("mark_schemes")).toBe(0);
  });

  it("anything but an explicit 'import' is only a check", async () => {
    asAdmin();
    await importRoute(uploadRequest(await packJson(), { mode: "oops" }));
    expect(await count("questions")).toBe(0);
  });

  it("imports picture multiple-choice questions: 1 mark, labels A-D, picture, and the letter on the teacher side only", async () => {
    asAdmin();
    const body = await (await importRoute(uploadRequest(await packJson()))).json();
    expect(body.summary).toMatchObject({ checkOnly: false, created: 4, updated: 0, newTopics: 1 });
    const qs = await rows("SELECT q.*, t.name AS topic FROM questions q JOIN topics t ON t.id = q.topic_id ORDER BY q.id");
    expect(qs).toHaveLength(4);
    for (const q of qs) {
      expect(q).toMatchObject({ type: "pic_mcq", level: "AS", max_marks: 1, topic: "3 Enzymes", owner_id: admin.id });
      expect(q.options).toEqual(["A", "B", "C", "D"]);
      expect(q.image_url).toMatch(new RegExp(`^/api/question-images/${q.id}\\?v=[0-9a-f]{12}$`));
    }
    expect(qs.map((q) => q.text)).toEqual(LABELS);
    const schemes = await rows("SELECT question_id, correct_option, points, accepted_answers FROM mark_schemes ORDER BY question_id");
    expect(schemes.map((s) => s.correct_option)).toEqual([0, 1, 2, 3]);
    expect(schemes.every((s) => s.points === null && s.accepted_answers === null)).toBe(true);
    const images = await rows("SELECT content_type, length(data) AS len FROM question_images");
    expect(images).toHaveLength(4);
    expect(images.every((i) => i.content_type === "image/webp" && (i.len as number) > 500)).toBe(true);
  });

  it("uploading the same pack again updates instead of duplicating, keeps the ids, and changes letter and picture", async () => {
    asAdmin();
    const before = await rows("SELECT id, image_url FROM questions ORDER BY id");
    const body = await (await importRoute(uploadRequest(await packJson(["D", "C", "B", "A"], 7)))).json();
    expect(body.summary).toMatchObject({ created: 0, updated: 4, newTopics: 0 });
    const after = await rows("SELECT id, image_url FROM questions ORDER BY id");
    expect(after.map((q) => q.id)).toEqual(before.map((q) => q.id));
    expect(after.map((q) => q.image_url)).not.toEqual(before.map((q) => q.image_url)); // new pictures: new ?v=
    expect((await rows("SELECT correct_option FROM mark_schemes ORDER BY question_id")).map((s) => s.correct_option)).toEqual([3, 2, 1, 0]);
    expect(await count("questions")).toBe(4);
    // put the original letters back for the tests below
    await importRoute(uploadRequest(await packJson()));
    expect((await rows("SELECT correct_option FROM mark_schemes ORDER BY question_id")).map((s) => s.correct_option)).toEqual([0, 1, 2, 3]);
  });

  it("refuses a logged-out visitor, a student and a teacher, and a GET; nothing is saved", async () => {
    const before = await count("questions");
    for (const user of [null, { id: 1, role: "student" as const }, { id: 2, role: "teacher" as const }]) {
      auth.user = user;
      await expect(importRoute(uploadRequest(await packJson(["B", "B", "B", "B"], 50)))).rejects.toThrow(/REDIRECT/);
      await expect(importGet()).rejects.toThrow(/REDIRECT/);
    }
    asAdmin();
    expect((await importGet()).status).toBe(405);
    expect(await count("questions")).toBe(before);
    expect((await rows("SELECT correct_option FROM mark_schemes ORDER BY question_id")).map((s) => s.correct_option)).toEqual([0, 1, 2, 3]);
  });

  it("refuses a cross-site POST before reading it, and an announced size over the limit", async () => {
    asAdmin();
    expect((await importRoute(uploadRequest(await packJson(), {}, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await importRoute(uploadRequest(await packJson(), {}, { "content-length": String(40 * 1024 * 1024) }))).status).toBe(413);
  });

  it("a bad file saves NOTHING (all or nothing), however far into the file the problem is", async () => {
    asAdmin();
    const good = JSON.parse(await packJson(["A", "A", "A", "A"], 90, "4 Other topic"));
    good.questions[3].answer = "Q"; // the LAST question is bad
    const before = { q: await count("questions"), t: await count("topics"), i: await count("question_images") };
    const body = await (await importRoute(uploadRequest(JSON.stringify(good)))).json();
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0]).toMatch(/Question 4/);
    expect({ q: await count("questions"), t: await count("topics"), i: await count("question_images") }).toEqual(before);

    // a picture with the right first bytes that cannot be decoded
    const damaged = JSON.parse(await packJson(["A", "A", "A", "A"], 91, "4 Other topic"));
    damaged.questions[2].image_base64 = Buffer.concat([Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBP"), Buffer.alloc(900, 5)]).toString("base64");
    const body2 = await (await importRoute(uploadRequest(JSON.stringify(damaged)))).json();
    expect(body2.errors[0]).toMatch(/cannot be read/);
    expect(await count("questions")).toBe(before.q);

    for (const [file, fields, pattern] of [
      ["not json at all", {}, /valid JSON/],
      [await packJson(), { subject_id: "9999" }, /choose a subject/],
      [null, {}, /choose the pack file/],
    ] as const) {
      const res = await (await importRoute(uploadRequest(file, fields as Record<string, string>))).json();
      expect(res.fatal).toMatch(pattern);
    }
    expect(await count("questions")).toBe(before.q);
  });

  it("never overwrites a different kind of question that has the same wording, and saves nothing else either", async () => {
    asAdmin();
    const other = (await rows("INSERT INTO topics (subject_id, name) VALUES ($1, '5 Collision') RETURNING id", [subjectId]))[0].id as number;
    await rows("INSERT INTO questions (topic_id, level, type, text, max_marks) VALUES ($1, 'AS', 'long', $2, 3)", [other, LABELS[2]]);
    const before = await count("questions");
    const body = await (await importRoute(uploadRequest(await packJson(["A", "B", "C", "D"], 3, "5 Collision")))).json();
    expect(body.fatal).toMatch(/not a picture multiple-choice question/);
    expect(await count("questions")).toBe(before);
    expect((await rows("SELECT type FROM questions WHERE topic_id = $1", [other])).map((q) => q.type)).toEqual(["long"]);
    await rows("DELETE FROM topics WHERE id = $1", [other]);
  });

  it("the import page is for the Hakimov only", async () => {
    asAdmin();
    expect(renderToStaticMarkup(await ImportPage())).toContain("Import picture multiple-choice questions");
    for (const user of [null, { id: 1, role: "student" as const }, { id: 2, role: "teacher" as const }]) {
      auth.user = user;
      await expect(ImportPage()).rejects.toThrow(/REDIRECT/);
    }
  });
});

describe("what a student sees and does", () => {
  it("the topic appears in the catalogue and the test page has four large buttons A-D per question, with no correct letter", async () => {
    const s = await newStudent();
    expect((await listSubjectCards()).find((c) => c.name === "Biology")).toMatchObject({ topics: 1, questions: 4 });
    const attemptId = await startTest(s);
    const test = await getTestForUser(attemptId, s);
    expect(test!.questions).toHaveLength(4);
    for (const q of test!.questions) {
      expect(q).toMatchObject({ type: "pic_mcq", maxMarks: 1, options: ["A", "B", "C", "D"], sent: false });
      expect(q.imageUrl).toMatch(/^\/api\/question-images\/\d+\?v=/);
    }
    const keys = [...allKeys(test)];
    expect(keys.filter((k) => /correct|scheme|answerLetter|letter|awarded|blanks|pairs/i.test(k))).toEqual([]);
    expect(JSON.stringify(test)).not.toMatch(/correct_option|mark_schemes/);

    asStudent(s);
    const html = renderToStaticMarkup(await TestPage({ params: Promise.resolve({ attemptId: String(attemptId) }), searchParams: Promise.resolve({}) }));
    for (const q of test!.questions) {
      for (const [i, letter] of LETTERS.entries()) {
        expect(html).toContain(`name="q${q.id}"`);
        expect(html).toContain(`aria-label="Answer ${letter}"`);
        expect(html).toMatch(new RegExp(`<input type="radio" data-qid="${q.id}" name="q${q.id}" value="${i}"`));
      }
      expect(html).toContain(q.imageUrl as string);
    }
    expect(html).toContain('class="pic-choices"');
    expect(html).toContain('class="pic-choice"');
    expect(html).not.toMatch(/correct_option|mark_schemes|"correct"/);
    // teacher mode shows "Send to teacher" for normal questions, but never for a picture multiple-choice one (it is marked at once)
    expect(html).not.toContain("to teacher</button>");
  });

  it("autosave accepts a letter 0-3 or nothing, and refuses everything else", async () => {
    const s = await newStudent();
    const attemptId = await startTest(s);
    const q = await qid(LABELS[0]);
    for (const [text, expected] of [["2", "saved"], ["0", "saved"], ["3", "saved"], ["", "saved"], ["4", "invalid"], ["9", "invalid"], ["-1", "invalid"], ["A", "invalid"], ["02", "invalid"], ["1 ", "invalid"], ["[1]", "invalid"], ["x".repeat(30000), "invalid"]] as const) {
      expect(await saveAnswer(s, attemptId, q, text, Date.now() + 1000 * ++seq)).toBe(expected);
    }
    // through the real action as well (the student id comes from the session)
    asStudent(s);
    expect(await saveAnswerAction(attemptId, q, "1", Date.now() + 5_000_000)).toMatchObject({ ok: true });
    expect((await rows("SELECT answer_text FROM answers WHERE attempt_id = $1 AND question_id = $2", [attemptId, q]))[0].answer_text).toBe("1");
  });

  it("a student cannot 'send' a picture answer to a teacher", async () => {
    const s = await newStudent();
    const attemptId = await startTest(s);
    const q = await qid(LABELS[0]);
    await saveAnswer(s, attemptId, q, "1");
    expect(await sendAnswer(s, attemptId, q)).toBe("not_found");
  });

  it("Finish marks at once by code, 1 mark each, and the student sees the score straight away (teacher checking is on)", async () => {
    const s = await newStudent();
    const attemptId = await startTest(s);
    // letters in the key: A, B, C, D for the four questions. Student: right, wrong, right, blank.
    await saveAnswer(s, attemptId, await qid(LABELS[0]), "0");
    await saveAnswer(s, attemptId, await qid(LABELS[1]), "3");
    await saveAnswer(s, attemptId, await qid(LABELS[2]), "2");
    asStudent(s);
    expect(await finishAttemptAction(attemptId)).toMatchObject({ ok: true });
    const attempt = (await rows("SELECT status, total_mark, max_total, done_at FROM attempts WHERE id = $1", [attemptId]))[0];
    expect(attempt).toMatchObject({ status: "done", total_mark: 2, max_total: 4 });
    expect(attempt.done_at).not.toBeNull();
    const marks = await rows("SELECT q.text, ans.mark, ans.marked_by FROM answers ans JOIN questions q ON q.id = ans.question_id WHERE ans.attempt_id = $1 ORDER BY q.id", [attemptId]);
    expect(marks.map((m) => m.mark)).toEqual([1, 0, 1, 0]);
    expect(marks.every((m) => m.marked_by === "code")).toBe(true);

    const results = await getResultsForUser(attemptId, s);
    expect(results!.attempt).toMatchObject({ status: "done", totalMark: 2, maxTotal: 4 });
    const keys = [...allKeys(results)];
    expect(keys.filter((k) => /correct|scheme|letter|awarded|blanks|pairs/i.test(k))).toEqual([]);
    const html = renderToStaticMarkup(await ResultsPage({ params: Promise.resolve({ attemptId: String(attemptId) }) }));
    expect(html).toContain("2");
    expect(html).not.toMatch(/correct_option|mark_schemes|Correct option/);
  });

  it("also marks at once with automatic marking on", async () => {
    process.env.MARKING_MODE = "auto";
    const s = await newStudent();
    const attemptId = await startTest(s);
    for (const [i, label] of LABELS.entries()) await saveAnswer(s, attemptId, await qid(label), String(i));
    asStudent(s);
    await finishAttemptAction(attemptId);
    expect((await rows("SELECT status, total_mark FROM attempts WHERE id = $1", [attemptId]))[0]).toMatchObject({ status: "done", total_mark: 4 });
  });

  it("a test that ALSO has a normal question: the picture answers are marked at once, the rest waits for the teacher", async () => {
    const topic = await topicId();
    const mixed = (await rows("INSERT INTO questions (topic_id, level, type, text, max_marks) VALUES ($1, 'AS', 'short', 'Name the enzyme in saliva.', 1) RETURNING id", [topic]))[0].id as number;
    await rows("INSERT INTO mark_schemes (question_id, accepted_answers) VALUES ($1, '[\"amylase\"]'::jsonb)", [mixed]);
    const s = await newStudent();
    const attemptId = await startTest(s);
    await saveAnswer(s, attemptId, await qid(LABELS[0]), "0");
    await saveAnswer(s, attemptId, mixed, "amylase");
    asStudent(s);
    await finishAttemptAction(attemptId);
    expect((await rows("SELECT status FROM attempts WHERE id = $1", [attemptId]))[0].status).toBe("queued");
    const marks = await rows("SELECT ans.question_id, ans.mark, ans.marked_by FROM answers ans WHERE ans.attempt_id = $1", [attemptId]);
    expect(marks.find((m) => m.question_id === mixed)).toMatchObject({ mark: null, marked_by: null }); // the short answer still waits for a teacher
    expect(marks.filter((m) => m.marked_by === "code")).toHaveLength(4); // all four picture answers (1 right, 3 blank) were marked by code
    expect(marks.filter((m) => m.marked_by === "code").map((m) => m.mark).sort()).toEqual([0, 0, 0, 1]);
    // the student still sees no mark for a test that is not fully checked
    const results = await getResultsForUser(attemptId, s);
    expect(results!.attempt.status).toBe("queued");
    await rows("UPDATE questions SET retired_at = now() WHERE id = $1", [mixed]);
  });

  it("markByCode: only the right letter gets the mark; blank or junk gets 0", () => {
    const m = (answerText: string, correctOption: number | null) => markByCode({ type: "pic_mcq", maxMarks: 1, answerText, correctOption, acceptedAnswers: null });
    expect([m("2", 2), m("1", 2), m("", 2), m("x", 2), m("-1", 2), m("2", null), m(" 2 ", 2)]).toEqual([1, 0, 0, 0, 0, 0, 1]);
  });

  it("one student cannot touch another student's picture test", async () => {
    const a = await newStudent();
    const b = await newStudent();
    const attemptId = await startTest(a);
    expect(await getTestForUser(attemptId, b)).toBeNull();
    expect(await saveAnswer(b, attemptId, await qid(LABELS[0]), "1")).toBe("not_found");
  });
});

describe("the picture route", () => {
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  it("needs a login; a logged-in student gets exactly the stored picture, typed and not sniffable", async () => {
    const id = await qid(LABELS[1]);
    auth.user = null;
    expect((await imageRoute(new Request("http://x"), ctx(String(id)))).status).toBe(401);
    asStudent(await newStudent());
    const res = await imageRoute(new Request("http://x"), ctx(String(id)));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toContain("private");
    const stored = (await rows("SELECT data FROM question_images WHERE question_id = $1", [id]))[0].data as Uint8Array;
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(stored))).toBe(true);
    for (const bad of ["abc", "-1", "0", "99999999", "1e3"]) expect((await imageRoute(new Request("http://x"), ctx(bad))).status).toBe(404);
  });
});

describe("the teacher's side", () => {
  it("the attempt page shows the student's letter and the correct letter (teacher side only)", async () => {
    const attemptId = (await rows("SELECT id FROM attempts WHERE status = 'done' ORDER BY id LIMIT 1"))[0].id as number;
    asAdmin();
    const html = renderToStaticMarkup(await AttemptReviewPage({ params: Promise.resolve({ id: String(attemptId) }) }));
    expect(html).toContain("Correct option");
    expect(html).toMatch(/Correct option: <strong>[A-D]<\/strong>/);
  });

  it("a picture multiple-choice question cannot be edited as a form (only by re-importing its pack)", async () => {
    asAdmin();
    const id = await qid(LABELS[0]);
    const html = renderToStaticMarkup(await EditQuestionPage({ params: Promise.resolve({ id: String(id) }) }));
    expect(html).toContain("Picture multiple choice");
    expect(html).not.toContain("<form");
    const form = new FormData();
    form.set("id", String(id));
    form.set("subject_id", String(subjectId));
    form.set("subject", "Biology");
    form.set("topic", "3 Enzymes");
    form.set("level", "AS");
    form.set("type", "long");
    form.set("question", "Changed to a long question");
    form.set("max_marks", "3");
    form.set("marking_scheme", "a point");
    const result = await updateQuestionAction({}, form).catch((e: Error) => ({ error: e.message }));
    expect(JSON.stringify(result)).toMatch(/cannot be edited here|Import the pack/);
    expect((await rows("SELECT type, text FROM questions WHERE id = $1", [id]))[0]).toMatchObject({ type: "pic_mcq", text: LABELS[0] });
  });
});
