// Multi-part LONG questions: one answer space per part, like an exam paper.
//
// PURE helpers, safe for BOTH the server and the browser (the test page imports this file). No database, no server imports,
// and they know nothing about the marking scheme: they only read the QUESTION text and what the STUDENT typed.
//
// 1. Finding the parts (`findQuestionParts`). Two kinds of question text are understood:
//    - text questions (CSV): lines that start with a label such as "(a)", "(b)(ii)", "(c)(i)" and end with the marks "[n]":
//          May/June 2021 · Paper 11 · Question 1
//          Anya scans an image ...                         <- context (shown above the parts)
//          (c)(i) Convert the hexadecimal code FC into denary. [1]
//          (c)(ii) The amount of green ... Show your working. [3]
//          Start each answer with its label.               <- hidden when the part boxes are shown
//      A labelled line WITHOUT marks (e.g. "(c) Unicode is a different character set.") is a stem: shown in its place, no box.
//      Lines after a labelled line belong to it (a part's text may run over several lines, the marks on the last one).
//    - picture questions (topical pack, lib/admin/topical-pack.ts `questionText`):
//          <source line>
//          Answer each part and start each answer with its label: (c)(i) [1], (c)(ii) [3]
//      The parts are the list after the colon; the picture holds their text. ("Answer the question [n]" has no parts.)
//    Anything unclear gives NO parts (null), and the page keeps the one big box it always had: fewer than 2 parts, a label used twice,
//    a line with marks but no label, or (when the question's max marks are given) part marks that do not add up to the maximum.
//
// 2. Storing the answer (`serialisePartAnswers` / `parsePartAnswers`). The answer stays ONE text in answers.answer_text, so the AI
//    marking, the queue, the results page and the teacher pages work unchanged. Each part is a header line "▶ <label>" followed
//    by what the student wrote, and the parts are separated by one empty line:
//          ▶ (c)(i)
//          252
//
//          ▶ (c)(ii)
//          0011 0010
//    - Every part left empty (or only spaces) = EXACTLY "" (lib/marking/mark-by-code.ts marks a blank long answer 0 at once).
//    - Round-trip safe: an answer line that starts with "▶" (after any number of "\") gets one extra "\" in front, and reading
//      removes it again, so nothing a student types can look like a header. A student practically never types "▶", so the stored
//      text stays clean for the AI and the teacher.
//    - A saved text that is not in this format (an answer saved before this existed, or after the question's parts changed)
//      gives null: the page then shows it in the old single box, untouched (see app/test/[attemptId]/TestForm.tsx).

/** The longest answer the server accepts for ONE question (lib/student/attempts.ts checks it). */
export const MAX_ANSWER_CHARS = 20_000;

export const PART_HEADER_MARK = "▶";

export type QuestionPart = { label: string; text: string; marks: number };

/** One thing to show, in reading order: an answerable part (with its index among the parts) or a stem (text only, no box). */
export type PartItem =
  | { kind: "part"; index: number; label: string; text: string; marks: number }
  | { kind: "stem"; label: string; text: string };

export type QuestionLayout = {
  intro: string; // the text shown above the parts (source line, context); never empty for real questions
  items: PartItem[]; // parts and stems in reading order
  parts: QuestionPart[]; // only the answerable parts, in order (index = PartItem.index)
};

const MAX_PARTS = 30;
// A label is one letter in brackets, optionally followed by more bracket groups: (a), (b)(ii), (d)(vi), (a)(i)(1).
const LABEL = /^\s*(\([a-z]\)(?:\((?:[a-z]|[ivx]{1,6}|\d{1,2})\)){0,3})(?=\s|$)/i;
const END_MARKS = /\s*\[(\d{1,3})\]\s*$/;
const INSTRUCTION_LINE = /^\s*start each answer with its label\.?\s*$/i;
const PICTURE_LIST = /^\s*answer each part and start each answer with its label:\s*(.*)$/i;
const PICTURE_ITEM = /^\s*((?:\([A-Za-z0-9]{1,6}\)){1,4})\s*\[(\d{1,3})\]\s*$/;

/**
 * The parts of a long question, or null when it should keep the single answer box.
 * `maxMarks` (optional): when given, the parts' marks must add up to it, otherwise null (a safety net: never hide a mark).
 */
export function findQuestionParts(text: string, maxMarks?: number): QuestionLayout | null {
  if (typeof text !== "string" || text.length === 0) return null;
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  const layout = findPictureParts(lines) ?? findTextParts(lines);
  if (!layout) return null;
  if (layout.parts.length < 2 || layout.parts.length > MAX_PARTS) return null;
  const labels = layout.parts.map((p) => p.label.toLowerCase());
  if (new Set(labels).size !== labels.length) return null;
  if (maxMarks !== undefined && layout.parts.reduce((sum, p) => sum + p.marks, 0) !== maxMarks) return null;
  return layout;
}

/** Picture questions: "Answer each part and start each answer with its label: (c)(i) [1], (c)(ii) [3]". */
function findPictureParts(lines: string[]): QuestionLayout | null {
  const at = lines.findIndex((l) => PICTURE_LIST.test(l));
  if (at === -1) return null;
  const list = PICTURE_LIST.exec(lines[at])![1];
  const parts: QuestionPart[] = [];
  for (const piece of list.split(",")) {
    const m = PICTURE_ITEM.exec(piece);
    if (!m) return null; // an item we do not understand: keep the single box
    parts.push({ label: m[1], text: "", marks: Number(m[2]) });
  }
  const intro = lines.filter((_, k) => k !== at).join("\n").trim();
  return { intro, parts, items: parts.map((p, index) => ({ kind: "part", index, ...p })) };
}

/** Text questions: labelled lines, each ending with its marks. */
function findTextParts(lines: string[]): QuestionLayout | null {
  // The instruction line is dropped (only when it is the last non-empty line, so nothing in the middle disappears).
  const body = [...lines];
  while (body.length > 0 && body[body.length - 1].trim() === "") body.pop();
  if (body.length > 0 && INSTRUCTION_LINE.test(body[body.length - 1])) body.pop();

  const first = body.findIndex((l) => LABEL.test(l));
  if (first === -1) return null;
  const introLines = body.slice(0, first);
  if (introLines.some((l) => END_MARKS.test(l))) return null; // marks before the first label = an unlabelled part

  // Cut the rest into blocks: a labelled line plus the lines that follow it, up to the next labelled line.
  const blocks: { label: string; lines: string[] }[] = [];
  for (const line of body.slice(first)) {
    const m = LABEL.exec(line);
    if (m) blocks.push({ label: m[1], lines: [line.slice(m[0].length).trim()] });
    else blocks[blocks.length - 1].lines.push(line);
  }

  const items: PartItem[] = [];
  const parts: QuestionPart[] = [];
  for (const block of blocks) {
    const withMarks = block.lines.map((l, k) => (END_MARKS.test(l) ? k : -1)).filter((k) => k !== -1);
    if (withMarks.length > 1) return null; // two marks in one block: unclear, keep the single box
    if (withMarks.length === 0) {
      items.push({ kind: "stem", label: block.label, text: block.lines.join("\n").trim() });
      continue;
    }
    const k = withMarks[0];
    const marks = Number(END_MARKS.exec(block.lines[k])![1]);
    const partLines = [...block.lines];
    partLines[k] = partLines[k].replace(END_MARKS, "");
    const part = { label: block.label, text: partLines.join("\n").trim(), marks };
    items.push({ kind: "part", index: parts.length, ...part });
    parts.push(part);
  }
  return { intro: introLines.join("\n").trim(), items, parts };
}

// --- storing the answer -------------------------------------------------------------------

const header = (label: string) => `${PART_HEADER_MARK} ${label}`;
const NEEDS_ESCAPE = /^\\*▶/; // a line that could be mistaken for a header (or an escaped one)
const ESCAPED = /^\\+▶/;

function escapeAnswer(answer: string): string {
  return answer
    .split("\n")
    .map((line) => (NEEDS_ESCAPE.test(line) ? `\\${line}` : line))
    .join("\n");
}

function unescapeAnswer(lines: string[]): string {
  return lines.map((line) => (ESCAPED.test(line) ? line.slice(1) : line)).join("\n");
}

/** One stored text from the answers per part (same order as `labels`). Every part blank = "" exactly. */
export function serialisePartAnswers(labels: string[], values: string[]): string {
  if (labels.every((_, k) => (values[k] ?? "").trim() === "")) return "";
  return labels.map((label, k) => `${header(label)}\n${escapeAnswer(values[k] ?? "")}`).join("\n\n");
}

/**
 * The answers per part from a stored text, or null when the text is not in the part format for exactly these labels
 * (an old free-text answer, or the question's parts changed). "" = every part empty.
 */
export function parsePartAnswers(text: string, labels: string[]): string[] | null {
  if (typeof text !== "string" || labels.length === 0) return null;
  if (text === "") return labels.map(() => "");
  const lines = text.split("\n");
  // Where each header is: every line that starts with "▶" must be the next expected header.
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith(PART_HEADER_MARK)) continue;
    if (lines[i] !== header(labels[starts.length] ?? "\u0000")) return null;
    starts.push(i);
  }
  if (starts.length !== labels.length || starts[0] !== 0) return null;
  const values: string[] = [];
  for (let k = 0; k < starts.length; k++) {
    const from = starts[k] + 1;
    if (k + 1 < starts.length) {
      const to = starts[k + 1] - 1; // the empty separator line before the next header
      if (to < from || lines[to] !== "") return null;
      values.push(unescapeAnswer(lines.slice(from, to)));
    } else {
      values.push(unescapeAnswer(lines.slice(from)));
    }
  }
  return values;
}

/**
 * The longest text ONE part box may hold, so that even the worst case (every line needing its escape "\") stays within
 * MAX_ANSWER_CHARS for the whole answer. An escape adds at most one character per line, i.e. at most half the length again.
 */
export function maxCharsPerPart(labels: string[]): number {
  const n = Math.max(1, labels.length);
  const overhead = labels.reduce((sum, l) => sum + header(l).length + 1, 0) + 2 * (n - 1);
  return Math.max(0, Math.floor((MAX_ANSWER_CHARS - overhead - n) / (1.5 * n)));
}

/** Rows for a part's box: about 2 for 1-2 marks, more for bigger parts (at most 10). */
export function rowsForMarks(marks: number): number {
  if (marks <= 2) return 2;
  return Math.min(10, marks + 1);
}
