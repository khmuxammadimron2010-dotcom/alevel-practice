// How the answers of the two "structured" question types are written down, and how a fill-in-the-blank question text is cut up.
//
// PURE helpers, safe for BOTH the server and the browser (the test page imports this file). They know nothing about the marking
// scheme: they only handle what a STUDENT typed or clicked.
//
//   fill_blank  the answer is JSON text like ["Pa","","N"]   (one entry per blank, "" = left empty)
//   match       the answer is JSON text like [1,null,0]      (per item: the chosen choice's 0-based number, null = not answered)
//
// The reading functions are LENIENT: anything odd (bad JSON, wrong length, wrong kinds of entries) becomes "not answered" instead of
// throwing, so an old or damaged answer can never break a page.

export const MAX_BLANK_CHARS = 200; // one blank's text
export const MAX_STRUCTURED_ITEMS = 40; // entries in one answer (the importer allows 20; this is only a safety limit)
export const MAX_STRUCTURED_JSON_CHARS = 10_000; // the whole JSON text of one answer

/** Parse JSON text into an array, or null when it is not valid JSON / not an array. */
function parseArray(text: string): unknown[] | null {
  if (typeof text !== "string" || text.length > MAX_STRUCTURED_JSON_CHARS) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Make a list exactly `count` long (cut or padded with `empty`). Without a count the list is returned as it is. */
function fit<T>(list: T[], count: number | undefined, empty: T): T[] {
  if (count === undefined) return list;
  const out = list.slice(0, count);
  while (out.length < count) out.push(empty);
  return out;
}

// --- fill_blank -------------------------------------------------------------------------

/** The student's blanks, as text. Entries that are not text count as empty. */
export function parseFillAnswer(text: string, count?: number): string[] {
  const list = (parseArray(text) ?? []).map((entry) => (typeof entry === "string" ? entry : ""));
  return fit(list, count, "");
}

export function serialiseFillAnswer(values: string[]): string {
  return JSON.stringify(values);
}

// --- match ------------------------------------------------------------------------------

/** The student's choice per item: a whole number >= 0, or null (not answered). Anything else counts as not answered. */
export function parseMatchAnswer(text: string, count?: number): (number | null)[] {
  const list = (parseArray(text) ?? []).map((entry) => (typeof entry === "number" && Number.isInteger(entry) && entry >= 0 ? entry : null));
  return fit<number | null>(list, count, null);
}

export function serialiseMatchAnswer(values: (number | null)[]): string {
  return JSON.stringify(values);
}

// --- "has the student answered this?" ------------------------------------------------------

/** True when the saved answer holds something (used for the "answered N of M" counter on the Finish box). */
export function isAnswered(type: string, text: string): boolean {
  if (type === "fill_blank") return parseFillAnswer(text).some((v) => v.trim() !== "");
  if (type === "match") return parseMatchAnswer(text).some((v) => v !== null);
  return text.trim() !== ""; // long, short, mcq (mcq stores the chosen option's number)
}

// --- the shape of a saved answer (server-side check before saving) -----------------------------

/**
 * What kind of thing is this text?
 *   "empty"    the empty string (nothing answered)
 *   "strings"  a JSON array of short texts (what fill_blank stores)
 *   "numbers"  a JSON array of small whole numbers and nulls (what match stores)
 *   "none"     anything else (not JSON, too big, too many entries, mixed entries, too-long blank, ...)
 * The server uses this together with the question's own blank / item counts (see saveAnswer in lib/student/attempts.ts).
 */
export type AnswerShape = "empty" | "strings" | "numbers" | "none";

export function answerShape(text: string): AnswerShape {
  if (text === "") return "empty";
  const list = parseArray(text);
  if (!list || list.length > MAX_STRUCTURED_ITEMS) return "none";
  if (list.every((e) => typeof e === "string" && e.length <= MAX_BLANK_CHARS)) return "strings";
  if (list.every((e) => e === null || (typeof e === "number" && Number.isInteger(e) && e >= 0 && e < 100))) return "numbers";
  return "none";
}

// --- cutting up a fill_blank question text --------------------------------------------------------

export type BlankPart = { kind: "text"; text: string } | { kind: "blank"; index: number }; // index is 0-based

/**
 * Cut "Pressure is {{1}} and force is {{2}}." into text and blank parts, in reading order.
 * A marker only becomes a blank when its number is between 1 and `count` and not used yet; any other `{{..}}` stays plain text.
 * A blank whose marker is missing from the text is added at the end, so there are always exactly `count` blanks to fill in.
 */
export function splitBlankText(text: string, count: number): BlankPart[] {
  const parts: BlankPart[] = [];
  const used = new Set<number>();
  let last = 0;
  for (const match of text.matchAll(/\{\{(\d{1,2})\}\}/g)) {
    const n = Number(match[1]);
    if (n < 1 || n > count || used.has(n)) continue; // not a usable marker: leave it inside the text
    const start = match.index ?? 0;
    if (start > last) parts.push({ kind: "text", text: text.slice(last, start) });
    parts.push({ kind: "blank", index: n - 1 });
    used.add(n);
    last = start + match[0].length;
  }
  if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
  for (let n = 1; n <= count; n++) if (!used.has(n)) parts.push({ kind: "blank", index: n - 1 });
  return parts;
}

// --- showing a saved answer to a person (results page, teacher page) --------------------------------

const LETTERS = "ABCDEFGHIJKLMNOPQRST";
export const letterOf = (index: number): string => LETTERS[index] ?? String(index + 1);

/** "1. Pa" per blank. An empty blank shows as "(left empty)". Never throws. */
export function describeFillAnswer(text: string, count: number | null): string[] {
  return parseFillAnswer(text, count ?? undefined).map((v, i) => `${i + 1}. ${v.trim() === "" ? "(left empty)" : v.trim()}`);
}

/** "Item 2 (Energy) → C. joule" per item. An unanswered item shows as "Item 2 (Energy) → no answer". Never throws. */
export function describeMatchAnswer(text: string, items: string[] | null, options: string[] | null): string[] {
  const count = items?.length ?? undefined;
  return parseMatchAnswer(text, count).map((choice, i) => {
    const item = items?.[i] ? ` (${items[i]})` : "";
    const chosen = choice === null || choice >= (options?.length ?? 0) ? "no answer" : `${letterOf(choice)}. ${options?.[choice] ?? ""}`;
    return `Item ${i + 1}${item} → ${chosen}`;
  });
}
