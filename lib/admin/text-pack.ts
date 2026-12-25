// Reading a "text pack": past papers typed out as text, used to replace the PICTURE questions of a topical pack one for one.
// Pure functions, no database. Admin code: the pack holds the marking scheme.
//
// Shape of the JSON file:
//   { format: "text-pack-1",
//     questions: [ { paper: "2021-MJ-11", number: 1, blocks: [
//        { t: "text", label?: "(a)", text, for?: ["(b)"] }               context (label = a stem above its parts)
//        { t: "picture", file: "x.png", for?: ["(a)"] }                   ONLY a diagram, never the whole question
//        { t: "part", label: "(a)(i)", text, marks, scheme: ["..."] } ] } ],   something the student answers
//     pictures: { "x.png": "<png as base64>" } }
//
// The same exam question is often split over several topics on the site: one picture question holds (a) and (b), another (c). So the
// pack stores whole exam questions, and buildTextVersion() makes the text of exactly the parts ONE picture question asks for.
import { findQuestionParts } from "../question-parts";

type TextBlock = { t: "text"; label: string; text: string; for: string[] | null };
type PictureBlock = { t: "picture"; file: string; for: string[] | null };
type PartBlock = { t: "part"; label: string; text: string; marks: number; scheme: string[] };
export type Block = TextBlock | PictureBlock | PartBlock;

export type TextPack = {
  questions: Map<string, Block[]>; // key = "2021-MJ-11 Q1"
  pictures: Map<string, Buffer>;
};
export type TextPackResult = { pack?: TextPack; fatal?: string; errors: string[] };

const MAX_ERRORS = 100;
export const MAX_TEXT = 5000; // the same limits as the question form (lib/admin/question-validation.ts), so a teacher can edit the result
export const MAX_POINT = 1000;
const MAX_PICTURE_BYTES = 1_500_000;
const LABEL = /^(?:\([a-z]\)(?:\([ivx]{1,6}\))?)?$/; // "", "(a)" or "(a)(ii)"
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** Read and check the whole file. Every problem is reported; one problem = nothing may be used. */
export function parseTextPack(file: string): TextPackResult {
  let json: unknown;
  try {
    json = JSON.parse(file);
  } catch {
    json = null;
  }
  if (!isObject(json) || json.format !== "text-pack-1" || !Array.isArray(json.questions) || !isObject(json.pictures)) {
    return { fatal: "This is not a text pack file.", errors: [] };
  }

  const errors: string[] = [];
  const pictures = new Map<string, Buffer>();
  for (const [name, value] of Object.entries(json.pictures)) {
    const bytes = typeof value === "string" ? Buffer.from(value, "base64") : Buffer.alloc(0);
    if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.length > MAX_PICTURE_BYTES) errors.push(`Picture ${name}: not a PNG picture of at most 1.5 MB`);
    else pictures.set(name, bytes);
  }

  const questions = new Map<string, Block[]>();
  for (const [i, q] of json.questions.entries()) {
    const where = isObject(q) ? `${q.paper} Q${q.number}` : `Question number ${i + 1} in the file`;
    if (!isObject(q) || !/^20\d\d-(MJ|ON|FM)-\d\d Q\d{1,2}$/.test(where) || !Array.isArray(q.blocks)) {
      errors.push(`${where}: no paper, number or blocks`);
      continue;
    }
    if (questions.has(where)) errors.push(`${where}: is in the file twice`);
    const { blocks, errors: wrong } = readBlocks(q.blocks as unknown[], pictures);
    errors.push(...wrong.map((e) => `${where}: ${e}`));
    questions.set(where, blocks);
  }
  if (errors.length > 0) return { errors: errors.slice(0, MAX_ERRORS) };
  if (questions.size === 0) return { fatal: "The file has no questions.", errors: [] };
  return { pack: { questions, pictures }, errors: [] };
}

/** The blocks of ONE exam question, checked. Use them only when `errors` is empty. */
export function readBlocks(raw: unknown[], pictures: Map<string, Buffer>): { blocks: Block[]; errors: string[] } {
  const blocks: Block[] = [];
  const errors: string[] = [];
  for (const b of raw) {
    const block = readBlock(b, pictures);
    if (typeof block === "string") errors.push(block);
    else blocks.push(block);
  }
  const labels = blocks.flatMap((b) => (b.t === "part" ? [b.label] : []));
  if (new Set(labels).size !== labels.length) errors.push("a part is there twice");
  return { blocks, errors };
}

/** One checked block, or a sentence that says what is wrong with it. */
function readBlock(b: unknown, pictures: Map<string, Buffer>): Block | string {
  if (!isObject(b)) return "a block is not an object";
  const label = b.label ?? "";
  if (typeof label !== "string" || !LABEL.test(label)) return `wrong label ${JSON.stringify(label)}`;
  const only = b.for === undefined ? null : b.for;
  if (only !== null && (!isStrings(only) || only.some((l) => l === "" || !LABEL.test(l)))) return `${label} wrong "for" list`;
  if (b.t === "picture") {
    if (typeof b.file !== "string" || !pictures.has(b.file)) return `the picture ${String(b.file)} is missing`;
    return { t: "picture", file: b.file, for: only };
  }
  if (typeof b.text !== "string" || b.text.trim() === "" || b.text.length > MAX_TEXT) return `${label} the text is empty or too long`;
  const text = b.text.trim();
  // These two would make the site cut the question at the wrong place (lib/question-parts.ts).
  if (text.split("\n").some((l) => /^\s*\([a-z]\)/i.test(l) || /\[\d{1,3}\]\s*$/.test(l))) return `${label} a line starts with a label or ends with [marks]`;
  if (b.t === "text") return { t: "text", label, text, for: only };
  if (b.t !== "part") return `${label} unknown kind of block`;
  if (!Number.isInteger(b.marks) || (b.marks as number) < 1 || (b.marks as number) > 100) return `${label} wrong marks`;
  if (!isStrings(b.scheme) || b.scheme.length === 0 || b.scheme.some((p) => p.trim() === "" || p.length > MAX_POINT)) return `${label} the marking scheme is missing or too long`;
  return { t: "part", label, text, marks: b.marks as number, scheme: b.scheme.map((p) => p.trim()) };
}

/**
 * The exam question a picture question comes from: "May/June 2021 · Paper 11 · Question 1" -> "2021-MJ-11 Q1".
 * Null when the first line does not say it.
 */
export function examKey(text: string): string | null {
  const m = /^(.*?)\b(20\d\d)\b.*?\bP(?:aper)?\s*(\d\d)\b.*?\bQ(?:uestion)?\s*(\d{1,2})(?!\d)/i.exec(text.split("\n")[0]);
  if (!m) return null;
  const series = /may|jun|summer/i.test(m[1]) ? "MJ" : /oct|nov|winter/i.test(m[1]) ? "ON" : /feb|mar/i.test(m[1]) ? "FM" : null;
  return series && `${m[2]}-${series}-${m[3]} Q${Number(m[4])}`;
}

/** What a picture question asks for: its part labels with marks, or one part without a label ("Answer the question [n]"). */
export function askedParts(text: string, maxMarks: number): { label: string; marks: number }[] | null {
  const list = /^\s*answer each part and start each answer with its label:\s*(.*)$/im.exec(text);
  if (list) {
    const parts = list[1].split(",").map((piece) => /^\s*((?:\([A-Za-z0-9]{1,6}\))+)\s*\[(\d{1,3})\]\s*$/.exec(piece));
    if (parts.some((p) => p === null)) return null;
    return parts.map((p) => ({ label: p![1].toLowerCase(), marks: Number(p![2]) }));
  }
  return /^\s*answer the question\b/im.test(text) ? [{ label: "", marks: maxMarks }] : null;
}

/** "(b)" covers "(b)", "(b)(i)", "(b)(ii)" ...; "" covers everything. */
export const covers = (label: string, part: string) => part === label || part.startsWith(`${label}(`) || label === "";

export type TextVersion = { ok: true; text: string; points: string[]; pictures: string[] } | { ok: false; reason: string };

/** The text version of ONE picture question: the same parts and marks, with only the context and diagrams those parts need. */
export function buildTextVersion(picture: { text: string; maxMarks: number }, pack: TextPack): TextVersion {
  const key = examKey(picture.text);
  if (!key) return { ok: false, reason: "its first line does not name an exam paper and question" };
  const blocks = pack.questions.get(key);
  if (!blocks) return { ok: false, reason: "this exam question is not in the file" };
  return buildFromBlocks(picture, blocks);
}

/** The same, from the blocks of its exam question. */
export function buildFromBlocks(picture: { text: string; maxMarks: number }, blocks: Block[]): TextVersion {
  const asked = askedParts(picture.text, picture.maxMarks);
  if (!asked) return { ok: false, reason: "its list of parts could not be read" };

  // The parts to use, each asked label with exactly its marks. Anything that does not fit is left alone.
  const all = blocks.filter((b): b is PartBlock => b.t === "part");
  const chosen = new Set<PartBlock>();
  for (const a of asked) {
    const under = all.filter((p) => covers(a.label, p.label));
    if (under.reduce((sum, p) => sum + p.marks, 0) !== a.marks) return { ok: false, reason: `the marks of ${a.label || "the question"} are different` };
    under.forEach((p) => chosen.add(p));
  }
  const parts = all.filter((p) => chosen.has(p));
  if (parts.reduce((sum, p) => sum + p.marks, 0) !== picture.maxMarks) return { ok: false, reason: "the marks do not add up" };
  const neededBy = (labels: string[] | null) => parts.filter((p) => labels === null || labels.some((l) => covers(l, p.label)));

  // Put the text together. Context must sit above the first label or behind a label (lib/question-parts.ts cuts the text at labels).
  const intro: string[] = [];
  const before = new Map<PartBlock, string[]>(); // context for exactly one part: goes inside that part
  const body: string[] = [];
  const pictures: string[] = [];
  const pictureUsers: PartBlock[][] = [];
  for (const b of blocks) {
    if (b.t === "part") {
      if (!chosen.has(b)) continue;
      const text = [...(before.get(b) ?? []), b.text].join("\n");
      const marks = `${/\|\s*$/.test(text) ? "\n" : " "}[${b.marks}]`; // after a table the marks get their own line
      body.push(`${b.label ? `${b.label} ` : ""}${text}${marks}`);
      continue;
    }
    const users = neededBy(b.t === "text" && b.label !== "" && b.for === null ? [b.label] : b.for);
    if (users.length === 0) continue;
    if (b.t === "picture") {
      pictures.push(b.file);
      pictureUsers.push(users);
    }
    else if (b.label !== "") body.push(`${b.label} ${b.text}`);
    else if (b.for === null || body.length === 0) intro.push(b.text);
    else if (users.length === 1) before.set(users[0], [...(before.get(users[0]) ?? []), b.text]);
    else intro.push(`For ${users.map((p) => p.label).join(", ")}: ${b.text}`);
  }
  // The picture stands on top of the whole question, so say which parts it is for when not every part uses it.
  const labels = pictureUsers.map((u) => u.map((p) => p.label).join(", "));
  if (pictures.length === 1 && pictureUsers[0].length < parts.length) intro.push(`The picture is for ${labels[0]}.`);
  if (pictures.length > 1 && new Set(labels).size > 1) intro.push(`The pictures, from top to bottom, are for ${labels.join(" and ")}.`);
  const text = [picture.text.split("\n")[0].trim(), ...intro, ...body].join("\n");
  if (text.length > MAX_TEXT) return { ok: false, reason: "the text is too long" };

  // Safety net: the test page must find exactly these parts, otherwise a student would get the wrong answer boxes.
  if (parts.length > 1) {
    const found = findQuestionParts(text, picture.maxMarks)?.parts.map((p) => p.label).join();
    if (found !== parts.map((p) => p.label).join()) return { ok: false, reason: "the parts of the text could not be recognised" };
  }
  return { ok: true, text, points: parts.flatMap((p) => p.scheme), pictures };
}
