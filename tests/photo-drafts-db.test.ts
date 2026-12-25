// "AI types the photos" (lib/admin/photo-reader.ts, photo-drafts.ts) and the ZIP download. In-memory Postgres and a fake AI:
// the real network is never used.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ user: null as null | { id: number; role: string } }));
vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("@/lib/auth", () => ({
  requireAdmin: async () => {
    if (auth.user?.role !== "admin") throw new Error("REDIRECT:/admin");
    return auth.user;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: () => ({ refresh: () => {} }) }));

import { memoryDb } from "./helpers/pglite";
import { testAdmin } from "./helpers/test-admin";
import { acceptDraftsAction, changeDraftAction, tryProblemsAgainAction } from "@/app/actions/photo-drafts";
import CheckDraftsPage from "@/app/admin/questions/photos/check/page";
import { GET as download } from "@/app/admin/questions/photos/download/route";
import PhotoQuestionsPage from "@/app/admin/questions/photos/page";
import { readAll } from "@/app/admin/questions/photos/read-all";
import { POST as readRoute } from "@/app/admin/questions/photos/read/route";
import { __setPhotoReader, countDrafts, listDrafts, listProblems, readPhoto, type ReadOutcome } from "@/lib/admin/photo-drafts";
import { buildReaderMessages, checkDraft, readReply, type PhotoQuestion } from "@/lib/admin/photo-reader";
import { findReplaceable, setQuestionRetired } from "@/lib/admin/question-retire";
import { createSubject } from "@/lib/admin/subjects";
import { questionText } from "@/lib/admin/topical-pack";
import { crc32 } from "@/lib/admin/zip";
import { getTestForUser, startOrResumeAttempt } from "@/lib/student/attempts";

let run: Awaited<ReturnType<typeof memoryDb>>["run"];
let photo: Buffer; // 400 x 1000: white, with a black box in the middle (the "drawing")
let scheme: Buffer;
const ids = { subject: 0, topic: 0, student: 0, written: 0, whole: 0, choice: 0 };
const one = async (sql: string, p: unknown[] = []) => (await run(sql, p)).rows[0] as Record<string, unknown>;

const WRITTEN_TEXT = questionText("May/June 2021 · Paper 21 · Question 3", [{ l: "(a)", m: 1 }, { l: "(b)(i)", m: 2 }]);
const goodWritten = () => ({
  problem: "",
  blocks: [
    { t: "text", text: "Fig. 3.1 shows a cell." },
    { t: "diagram", left: 250, top: 400, right: 750, bottom: 600 },
    { t: "part", label: "(a)", text: "(a) Name the cell. [1]", marks: 1, scheme: ["SECRET red blood\ncell"] },
    { t: "text", label: "(b)", text: "Look at the nucleus." },
    { t: "part", label: "(b)(i)", text: "Explain its role.", marks: 2, scheme: ["SECRET holds DNA", "SECRET controls the cell"] },
  ] as Record<string, unknown>[],
});
const goodChoice = () => ({ problem: "", text: "Which molecule stores energy?", diagrams: [], options: ["starch", "water", "oxygen", "urea"] });

let reply: unknown;
let asked: PhotoQuestion[] = [];
const form = (fields: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.set(k, v); return f; };
const picks = (list: unknown[]) => form({ picks: JSON.stringify(list) });
const asPick = (d: Awaited<ReturnType<typeof listDrafts>>[number]) => ({ id: d.id, stamp: d.stamp, text: d.text, points: d.points, options: d.options });
const read = (id: number | string, headers: Record<string, string> = {}) => readRoute(new Request("http://localhost/x", { method: "POST", body: String(id), headers: { host: "localhost", ...headers } }));
const render = async (page: Promise<unknown>) => renderToStaticMarkup((await page) as never);
const question = (over: Partial<PhotoQuestion> = {}): PhotoQuestion => ({ type: "long", text: WRITTEN_TEXT, maxMarks: 3, image: photo, imageType: "image/png", points: null, schemeImage: scheme, schemeType: "image/png", ...over });

beforeAll(async () => {
  ({ run } = await memoryDb());
  const black = await sharp({ create: { width: 200, height: 200, channels: 3, background: "#000" } }).png().toBuffer();
  photo = await sharp({ create: { width: 400, height: 1000, channels: 3, background: "#fff" } }).composite([{ input: black, left: 100, top: 400 }]).png().toBuffer();
  scheme = await sharp({ create: { width: 50, height: 50, channels: 3, background: "#777" } }).png().toBuffer();

  auth.user = await testAdmin();
  await createSubject("Biology");
  ids.subject = (await one("SELECT id FROM subjects")).id as number;
  ids.topic = (await one("INSERT INTO topics (subject_id, name) VALUES ($1, 'Cells') RETURNING id", [ids.subject])).id as number;
  const cls = (await one("INSERT INTO classes (name) VALUES ('10A') RETURNING id")).id;
  ids.student = (await one("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('s@x.test', 'S', 'x', 'student', $1) RETURNING id", [cls])).id as number;
  const add = async (type: string, text: string, marks: number, correct: number | null) => {
    const id = (await one(
      "INSERT INTO questions (topic_id, level, type, text, options, max_marks) VALUES ($1, 'AS', $2, $3, $4::jsonb, $5) RETURNING id",
      [ids.topic, type, text, type === "pic_mcq" ? '["A","B","C","D"]' : null, marks],
    )).id as number;
    await run("UPDATE questions SET image_url = '/api/question-images/' || id || '?v=1' WHERE id = $1", [id]);
    await run("INSERT INTO question_images (question_id, data, version) VALUES ($1, $2, '1')", [id, photo]);
    await run("INSERT INTO mark_schemes (question_id, correct_option, image, image_type) VALUES ($1, $2, $3, $4)", [id, correct, correct === null ? scheme : null, correct === null ? "image/png" : null]);
    return id;
  };
  ids.written = await add("long", WRITTEN_TEXT, 3, null);
  ids.whole = await add("long", questionText("May/June 2021 · Paper 21 · Question 4", [{ l: "—", m: 3 }]), 3, null);
  ids.choice = await add("pic_mcq", "May/June 2021 · Paper 11 · Question 7", 1, 2);
});
beforeEach(() => {
  asked = [];
  __setPhotoReader(async (q) => {
    asked.push(q);
    if (reply instanceof Error) throw reply;
    return { text: typeof reply === "string" ? reply : JSON.stringify(reply), usage: { inputTokens: 100, outputTokens: 10 } };
  });
});
afterAll(() => __setPhotoReader(null));

describe("reading the AI's answer", () => {
  it("builds the question, cuts the drawing out of the photo and takes the marks and labels away from the wording", async () => {
    const r = await readReply(question(), goodWritten());
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    expect(r.draft.text.split("\n")[0]).toBe("May/June 2021 · Paper 21 · Question 3");
    expect(r.draft.text).toContain("(a) Name the cell. [1]");
    expect(r.draft.text).toContain("(b) Look at the nucleus.");
    expect(r.draft.text).toMatch(/\(b\)\(i\) Explain its role\.\s\[2\]/);
    expect(r.draft.points!.join("|")).toContain("SECRET red blood cell");
    expect(r.draft.warnings).toEqual([]);
    const cut = sharp(r.draft.diagram!);
    expect(await cut.metadata()).toMatchObject({ width: 200, height: 200 });
    expect((await cut.stats()).channels[0].mean).toBeLessThan(5); // exactly the black box
  });

  it("refuses anything that does not fit the photo question, and never guesses", async () => {
    const bad = async (change: (w: ReturnType<typeof goodWritten>) => unknown) => {
      const w = goodWritten();
      const r = await readReply(question(), change(w) ?? w);
      return r.ok ? "ok" : r.reason;
    };
    expect(await bad((w) => { w.blocks[4].marks = 3; })).toMatch(/marks/);
    expect(await bad((w) => { w.blocks.pop(); })).toMatch(/does not fit/);
    expect(await bad((w) => { w.blocks[4].scheme = []; })).toMatch(/does not fit/);
    expect(await bad((w) => { w.problem = "The photo is cut off"; })).toBe("The AI says: The photo is cut off");
    for (const junk of [null, 5, "x", [], {}, { blocks: "x" }, { blocks: [null] }]) expect(await bad(() => (junk === null ? { blocks: null } : junk))).toMatch(/could not be used/);

    const choice = question({ type: "pic_mcq", text: "Paper 11 · Question 7", maxMarks: 1 });
    expect((await readReply(choice, goodChoice())).ok).toBe(true);
    expect(await readReply(choice, { ...goodChoice(), options: ["a", "b", "c"] })).toMatchObject({ ok: false });
    expect(await readReply(choice, { ...goodChoice(), options: ["a", "b", "c", "c"] })).toMatchObject({ ok: false });
  });

  it("accepts the same answer written in another way", async () => {
    const [text, drawing, a, b, bi] = goodWritten().blocks;
    const usual = await readReply(question(), goodWritten());
    const other = await readReply(question(), [{ problem: "None", blocks: [
      { ...text, label: null, for: ["all"] }, { t: "image", box_2d: [400, 250, 600, 750] },
      { ...a, label: "3(a)", marks: "1", scheme: "SECRET red blood cell" }, { ...b, label: "b" }, { ...bi, label: "(i)", marks: undefined },
      { t: "part", label: "(c)", text: "Not on this question.", marks: 4, scheme: [] },
    ] }]);
    expect(drawing).toBeTruthy();
    expect(usual.ok && other.ok && other.draft).toEqual(usual.ok && usual.draft);

    // Lines that look like parts or marks are kept, but cannot cut the question.
    const w = goodWritten();
    w.blocks[4].text = "Explain:\n(i) this [1]\n(ii) that";
    const r = await readReply(question(), w);
    expect(r.ok && r.draft.text).toContain("(b)(i) Explain:\ni) this (1 mark)\nii) that [2]");

    const choice = question({ type: "pic_mcq", text: "Paper 11 · Question 7", maxMarks: 1 });
    const options = async (o: unknown) => { const c = await readReply(choice, { ...goodChoice(), options: o }); return c.ok ? c.draft.options : c.reason; };
    expect(await options({ A: "one", B: "two", C: "three", D: 4 })).toEqual(["one", "two", "three", "4"]);
    expect(await options(["A one", "B. two", "C) three", "D four"])).toEqual(["one", "two", "three", "four"]);
    expect(await options(["A cell", "tissue", "organ", "system"])).toEqual(["A cell", "tissue", "organ", "system"]);
  });

  it("a drawing with a strange place, or choices that are drawings, keep the whole photo and say so", async () => {
    const w = goodWritten();
    w.blocks[1].right = 100;
    const r = await readReply(question(), w);
    expect(r.ok && [r.draft.boxes[0].right, r.draft.warnings.length]).toEqual([1000, 1]);
    const c = await readReply(question({ type: "pic_mcq", text: "Paper 11 · Question 7", maxMarks: 1 }), { ...goodChoice(), options: ["A", "B", "C", "D"] });
    expect(c.ok && [c.draft.options!.join(""), c.draft.diagram !== null]).toEqual(["ABCD", true]);
  });

  it("warns when the text speaks of a figure but no picture was cut out", async () => {
    const w = goodWritten();
    w.blocks.splice(1, 1);
    const r = await readReply(question(), w);
    expect(r.ok && r.draft.warnings.length).toBe(1);
  });

  it("the check also holds for wording the Hakimov changed", async () => {
    const r = await readReply(question(), goodWritten());
    if (!r.ok) throw new Error(r.reason);
    const q = question();
    const d = { text: r.draft.text, points: r.draft.points, options: null };
    expect(checkDraft(q, d)).toBeNull();
    expect(checkDraft(q, { ...d, text: d.text.replace("[2]", "[1]") })).toMatch(/parts or their marks/);
    expect(checkDraft(q, { ...d, text: d.text.replace("Question 3", "Question 9") })).toMatch(/first line/);
    expect(checkDraft(q, { ...d, points: [] })).toMatch(/marking scheme/);
  });

  it("sends the photo with its real type, the wanted parts and the scheme photo; multiple choice never tells the answer", () => {
    const written = JSON.stringify(buildReaderMessages(question({ imageType: "image/webp" })));
    expect(written).toContain("data:image/webp;base64,");
    expect(written).toContain("(a) [1], (b)(i) [2]");
    expect(written.match(/base64,/g)).toHaveLength(2);
    expect(JSON.stringify(buildReaderMessages(question({ type: "pic_mcq" }))).match(/base64,/g)).toHaveLength(1);
  });
});

describe("from photo to text question", () => {
  it("a draft changes nothing for students; the tokens are counted", async () => {
    reply = goodWritten();
    expect(await (await read(ids.written)).json()).toEqual({ result: "typed" });
    reply = "```json\n" + JSON.stringify(goodChoice()) + "\n```";
    expect(await (await read(ids.choice)).json()).toEqual({ result: "typed" });
    reply = { problem: "The bottom of the photo is missing" };
    expect(await (await read(ids.whole)).json()).toMatchObject({ result: "problem", reason: expect.any(String) });

    expect(await countDrafts(ids.subject)).toEqual({ unread: [], waiting: 2, problems: 1 });
    expect((await listProblems(ids.subject))[0].problem).toContain("bottom of the photo");
    expect(await one("SELECT requests, input_tokens::int AS i FROM ai_usage")).toMatchObject({ requests: 3, i: 300 });
    expect(await one("SELECT count(*)::int AS n FROM questions WHERE retired_at IS NULL")).toEqual({ n: 3 });
  });

  it("the check page shows photo, text, drawing and the right choice; the photos page shows the numbers", async () => {
    const html = await render(CheckDraftsPage({ searchParams: Promise.resolve({ subject: String(ids.subject) }) }));
    expect(html).toContain("Name the cell.");
    expect(html).toContain("data:image/png;base64,");
    expect(html).toMatch(/oxygen <b>✓ right answer/);
    expect(html).toContain("bottom of the photo");
    await expect(CheckDraftsPage({ searchParams: Promise.resolve({ subject: "999" }) })).rejects.toThrow("NOT_FOUND");
    await expect(CheckDraftsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("NOT_FOUND");
    const photos = () => render(PhotoQuestionsPage({ searchParams: Promise.resolve({ subject: String(ids.subject) }) }));
    vi.stubEnv("OPENROUTER_API_KEY", "");
    expect(await photos()).toContain("OPENROUTER_API_KEY is missing");
    vi.stubEnv("OPENROUTER_API_KEY", "k");
    expect(await photos()).toContain("Check the texts");
    vi.unstubAllEnvs();
  });

  it("the picture can be cut bigger or left out, and an old page is then refused", async () => {
    const before = (await listDrafts(ids.subject)).find((d) => d.id === ids.written)!;
    await changeDraftAction({}, form({ id: String(ids.written), what: "bigger" }));
    const bigger = (await listDrafts(ids.subject)).find((d) => d.id === ids.written)!;
    expect(await sharp(Buffer.from(bigger.diagram!)).metadata()).toMatchObject({ width: 224, height: 260 });
    expect(await acceptDraftsAction({}, picks([asPick(before)]))).toMatchObject({ error: expect.stringContaining("Reload") });
    expect(await changeDraftAction({}, form({ id: "1e3x", what: "keep" }))).toHaveProperty("error");
    expect(await changeDraftAction({}, form({ id: String(ids.written), what: "drop" }))).toHaveProperty("error");
  });

  it("junk and wrong wording are refused as a whole", async () => {
    const drafts = await listDrafts(ids.subject);
    for (const junk of ["", "[]", "{}", "[null]", '[{"id":"1"}]', JSON.stringify([asPick(drafts[0]), asPick(drafts[0])])]) {
      expect(await acceptDraftsAction({}, form({ picks: junk })), junk).toHaveProperty("error");
    }
    const wrong = drafts.map(asPick).map((p) => (p.id === ids.written ? { ...p, text: p.text.replace("[2]", "[9]") } : p));
    expect(await acceptDraftsAction({}, picks(wrong))).toMatchObject({ error: expect.stringContaining("Nothing was changed") });
    expect(await one("SELECT count(*)::int AS n FROM questions WHERE text_version_of IS NOT NULL")).toEqual({ n: 0 });
  });

  it("using the texts makes text questions with the Hakimov's corrections, keeps the right answer and retires the photos", async () => {
    const list = (await listDrafts(ids.subject)).map(asPick).map((p) => (p.id === ids.written ? { ...p, text: p.text.replace("Name the cell.", "Name this cell.") } : p));
    expect(await acceptDraftsAction({}, picks(list))).toEqual({ done: "2 questions are text now." });

    const twin = await one("SELECT q.id, q.type, q.text, q.image_url, q.max_marks, m.points, (m.image IS NOT NULL) AS pic FROM questions q JOIN mark_schemes m ON m.question_id = q.id WHERE text_version_of = $1", [ids.written]);
    expect(twin).toMatchObject({ type: "long", max_marks: 3, pic: true });
    expect(twin.text).toContain("Name this cell.");
    expect(twin.image_url).toMatch(new RegExp(`^/api/question-images/${twin.id}\\?v=`));
    const choice = await one("SELECT q.id, q.type, q.options, q.image_url, m.correct_option, m.points FROM questions q JOIN mark_schemes m ON m.question_id = q.id WHERE text_version_of = $1", [ids.choice]);
    expect(choice).toMatchObject({ type: "mcq", options: ["starch", "water", "oxygen", "urea"], image_url: null, correct_option: 2, points: null });
    expect(await one("SELECT count(*)::int AS n FROM questions WHERE retired_at IS NOT NULL")).toEqual({ n: 2 });
    expect(await countDrafts(ids.subject)).toEqual({ unread: [], waiting: 0, problems: 1 });

    // A twin belongs to its own photo only: it never counts as the text version of a neighbour.
    expect((await findReplaceable(ids.subject)).replaceable).toBe(0);
  });

  it("a student gets the texts, and never the scheme", async () => {
    const started = (await startOrResumeAttempt(ids.student, ids.topic, "AS")) as { attemptId: number };
    const test = JSON.stringify(await getTestForUser(started.attemptId, ids.student));
    expect(test).toContain("Name this cell.");
    expect(test).toContain("starch");
    expect(test).not.toContain("SECRET");
  });

  it("going back: restoring the photo puts the text away", async () => {
    expect(await setQuestionRetired(auth.user!.id, ids.choice, false)).toBe(true);
    expect((await one("SELECT retired_at FROM questions WHERE text_version_of = $1", [ids.choice])).retired_at).not.toBeNull();
    // Reading it again reuses the same text question.
    reply = goodChoice();
    expect(await readPhoto(ids.choice)).toEqual({ result: "typed" });
    expect(await acceptDraftsAction({}, picks((await listDrafts(ids.subject)).map(asPick)))).toHaveProperty("done");
    expect(await one("SELECT count(*)::int AS n FROM questions WHERE text_version_of = $1 AND retired_at IS NULL", [ids.choice])).toEqual({ n: 1 });
  });

  it("problems can be tried again; a photo the Hakimov keeps is left alone", async () => {
    await tryProblemsAgainAction(ids.subject);
    expect((await countDrafts(ids.subject)).unread).toEqual([ids.whole]);
    reply = { problem: "", blocks: [{ t: "part", label: "", text: "Describe osmosis.", marks: 3, scheme: ["water moves"] }] };
    expect(await readPhoto(ids.whole)).toEqual({ result: "typed" });
    await changeDraftAction({}, form({ id: String(ids.whole), what: "keep" }));
    await tryProblemsAgainAction(ids.subject);
    expect(await countDrafts(ids.subject)).toEqual({ unread: [], waiting: 0, problems: 1 });
    await changeDraftAction({}, form({ id: String(ids.whole), what: "again" }));
    expect((await countDrafts(ids.subject)).unread).toEqual([ids.whole]);
  });
});

describe("limits and guards", () => {
  it("AI trouble: busy is tried later, a bad key stops, an odd photo is a problem", async () => {
    const failed = async (status?: number) => { reply = Object.assign(new Error("x"), { status }); return (await readPhoto(ids.whole)).result; };
    expect([await failed(429), await failed(503), await failed()]).toEqual(["busy", "busy", "busy"]);
    expect([await failed(401), await failed(402)]).toEqual(["stop", "stop"]);
    expect((await countDrafts(ids.subject)).unread).toEqual([ids.whole]); // nothing was saved by any of these
    expect(await failed(400)).toBe("problem");
    reply = "not json";
    expect((await readPhoto(ids.whole)).result).toBe("problem");
  });

  it("asks for a shorter answer when there is little credit, and passes on what OpenRouter says", async () => {
    __setPhotoReader(null);
    vi.stubEnv("OPENROUTER_API_KEY", "k");
    const sizes: number[] = [];
    let answers: { status: number; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      sizes.push(JSON.parse(init.body).max_tokens);
      const { status, body } = answers.shift()!;
      return Response.json(body, { status });
    });
    const says = async (...list: typeof answers) => { answers = list; return readPhoto(ids.whole); };
    const poor = { status: 402, body: { error: { code: 402, message: "can only afford 4000" } } };
    const good = { status: 200, body: { choices: [{ message: { content: JSON.stringify({ blocks: [{ t: "part", text: "Describe osmosis.", marks: 3, scheme: ["water moves"] }] }) } }] } };
    expect(await says(poor, good)).toEqual({ result: "typed" });
    expect(sizes).toEqual([8000, 3000]);
    expect(await says(poor, poor)).toMatchObject({ result: "stop", message: expect.stringContaining("can only afford 4000") });
    expect(await says({ status: 400, body: { error: { message: "x is not a valid model ID" } } })).toMatchObject({ result: "stop", message: expect.stringContaining("valid model ID") });
    expect(await says({ status: 200, body: { error: { code: 429, message: "slow down" } } })).toMatchObject({ result: "busy", message: expect.stringContaining("slow down") });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("the message from the live site: OpenRouter lets only two photos run at once, and still every photo is read", async () => {
    __setPhotoReader(null);
    vi.stubEnv("OPENROUTER_API_KEY", "k");
    let running = 0;
    const sent: { reasoning?: unknown }[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      if (running >= 2) return Response.json({ error: { code: 402, message: "This request would exceed your available credits given your current in-flight requests. Retry after in-flight requests settle, or add credits." } }, { status: 402 });
      running++;
      await new Promise((r) => setTimeout(r, 20));
      running--;
      return Response.json({ choices: [{ message: { content: JSON.stringify({ blocks: [{ t: "part", text: "Describe osmosis.", marks: 3, scheme: ["water moves"] }] }) } }] });
    });
    const log: string[] = [];
    await readAll([1, 2, 3, 4, 5], { ask: () => readPhoto(ids.whole), stopped: () => false, sleep: async () => {}, onDone: (o) => log.push(o.result), onWait: () => {}, onHalt: (m) => log.push(m) });
    expect(log).toEqual(["typed", "typed", "typed", "typed", "typed"]);
    expect(sent[0].reasoning).toEqual({ effort: "low" });

    // Never free: the last one waits longer and longer, says so, and gives up in the end. Real lack of credit stops at once.
    const run = async (o: ReadOutcome) => {
      const waits: number[] = [];
      const halts: string[] = [];
      await readAll([1, 2, 3, 4], { ask: async () => o, stopped: () => false, sleep: async (s) => void waits.push(s), onDone: () => {}, onWait: () => {}, onHalt: (m) => halts.push(m) });
      return { waits, halts: halts.length };
    };
    expect(await run({ result: "busy", message: "x" })).toEqual({ waits: [10, 30, 60, 120, 300], halts: 1 });
    expect((await run({ result: "stop", message: "x" })).waits).toEqual([]);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("an answer that was cut off is asked for once more with more room; a strange answer never blocks the others", async () => {
    __setPhotoReader(null);
    vi.stubEnv("OPENROUTER_API_KEY", "k");
    const sizes: number[] = [];
    let content = JSON.stringify({ blocks: [{ t: "part", text: "Describe osmosis.", marks: 3, scheme: ["water moves"] }] });
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      const max = JSON.parse(init.body).max_tokens;
      sizes.push(max);
      const usage = { prompt_tokens: 10, completion_tokens: 5 };
      return Response.json(max < 10_000 ? { choices: [{ finish_reason: "length", message: { content: null } }], usage } : { choices: [{ message: { content } }], usage });
    });
    const used = async () => Number((await one("SELECT coalesce(sum(input_tokens + output_tokens), 0) AS n FROM ai_usage")).n);
    const before = await used();
    expect(await readPhoto(ids.whole)).toEqual({ result: "typed" });
    expect(sizes).toEqual([8000, 16000]);
    expect((await used()) - before).toBe(30); // both answers cost something

    // A character Postgres cannot store: a problem of this photo, not of the website.
    content = JSON.stringify({ blocks: [{ t: "part", text: "Describe \u0000 osmosis.", marks: 3, scheme: ["water moves"] }] });
    expect(["typed", "problem"]).toContain((await readPhoto(ids.whole)).result);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("stops at half of the daily AI limit, before the AI is asked", async () => {
    vi.stubEnv("AI_DAILY_TOKEN_CAP", "200");
    asked = [];
    expect(await readPhoto(ids.whole)).toMatchObject({ result: "stop" });
    expect(asked).toEqual([]);
    vi.unstubAllEnvs();
  });

  it("only photo questions in use are read; other websites and junk are refused", async () => {
    asked = [];
    expect(await readPhoto(ids.written)).toEqual({ result: "gone" }); // retired by now
    expect((await read(ids.whole, { origin: "https://evil.example" })).status).toBe(403);
    for (const junk of ["", "0", "-1", "1 OR 1=1", "99999999999"]) expect((await read(junk)).status, junk).toBe(400);
    expect(asked).toEqual([]);
  });

  it("only the Hakimov", async () => {
    const admin = auth.user;
    for (const user of [null, { id: 5, role: "teacher" }, { id: ids.student, role: "student" }]) {
      auth.user = user;
      for (const call of [
        () => read(ids.whole), () => download(new Request("http://localhost/x")), () => acceptDraftsAction({}, picks([])), () => changeDraftAction({}, form({ id: "1", what: "keep" })),
        () => tryProblemsAgainAction(ids.subject), () => CheckDraftsPage({ searchParams: Promise.resolve({ subject: String(ids.subject) }) }),
      ]) await expect(call()).rejects.toThrow("REDIRECT:/admin");
    }
    auth.user = admin;
  });
});

describe("the download", () => {
  it("is a ZIP that a normal program can open, with the list, the photos and the mark schemes", async () => {
    await setQuestionRetired(auth.user!.id, ids.choice, false);
    const res = await download(new Request(`http://localhost/x?subject=${ids.subject}`));
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="photo-questions-biology.zip"');
    expect(res.headers.get("cache-control")).toContain("no-store");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zip-test-"));
    try {
      const file = path.join(dir, "a.zip");
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      const python = `import sys, zipfile, json\nz = zipfile.ZipFile(sys.argv[1])\nprint(json.dumps({"bad": z.testzip(), "names": z.namelist(), "list": z.read("list.csv").decode("utf-8-sig"), "size": len(z.read("photos/${ids.whole}.png"))}))`;
      const out = JSON.parse(execFileSync("python3", ["-I", "-c", python, file], { encoding: "utf8" }));
      expect(out.bad).toBeNull();
      expect(out.names.sort()).toEqual(["list.csv", `mark-schemes/${ids.whole}.png`, `photos/${ids.choice}.png`, `photos/${ids.whole}.png`].sort());
      expect(out.size).toBe(photo.length);
      expect(out.list).toContain(`${ids.choice},Biology,Cells,AS,multiple choice,1,May/June 2021 · Paper 11 · Question 7,C,photos/${ids.choice}.png,`);
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });

  it("knows its subjects, and its checksum is the standard one", async () => {
    expect((await download(new Request("http://localhost/x"))).headers.get("content-disposition")).toContain("photo-questions-all.zip");
    for (const junk of ["999", "x", "1%20OR%201"]) expect((await download(new Request(`http://localhost/x?subject=${junk}`))).status, junk).toBe(404);
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });
});
