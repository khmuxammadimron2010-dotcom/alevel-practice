// Instant marking by plain code (no AI): multiple choice and short exact answers.
// Pure function, so it is easy to test. The caller supplies the scheme values; this file
// never reads the database and never returns scheme text.

export type CodeMarkInput = {
  type: "long" | "short" | "mcq" | "fill_blank" | "match" | "pic_mcq";
  maxMarks: number;
  answerText: string; // what the student saved (mcq: the chosen option's index, e.g. "2"; fill_blank / match: JSON text, see below)
  correctOption: number | null; // mcq: 0-based index of the right option
  acceptedAnswers: string[] | null; // short: every accepted answer
  blanks?: { accepted: string[]; marks: number }[] | null; // fill_blank: scheme per blank, in blank order
  pairs?: { option: number; marks: number }[] | null; // match: scheme per item, in item order
};

/** Trim, collapse runs of whitespace to one space, ignore upper/lower case. Nothing else (no numeric or symbol equivalence). */
export function normalise(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Read the saved JSON answer as an array. Bad JSON or anything that is not an array = an empty answer. */
function parseJsonArray(answerText: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(answerText);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * fill_blank: the answer is JSON text like ["Pa","","N"] (one entry per blank). A blank earns its marks when the student's text
 * equals ANY accepted alternative the teacher listed (trimmed, whitespace collapsed, ignoring case). Missing entries count as
 * empty, extra entries are ignored, entries that are not text count as empty.
 */
function markFillBlank(q: CodeMarkInput): number {
  const given = parseJsonArray(q.answerText);
  let total = 0;
  (q.blanks ?? []).forEach((blank, i) => {
    const entry = given[i];
    if (typeof entry !== "string" || entry.trim() === "") return;
    const wanted = normalise(entry);
    if (blank.accepted.some((a) => normalise(a) === wanted)) total += blank.marks;
  });
  return total;
}

/**
 * match: the answer is JSON text like [1,null,0] (the chosen option's index per item, null = not answered). An item earns its marks
 * when the chosen option equals the scheme's option. Two items may choose the same option. Anything that is not a whole number
 * counts as not answered.
 */
function markMatch(q: CodeMarkInput): number {
  const given = parseJsonArray(q.answerText);
  let total = 0;
  (q.pairs ?? []).forEach((pair, i) => {
    if (given[i] === pair.option) total += pair.marks;
  });
  return total;
}

/**
 * The mark for this answer, or null when code cannot mark it (a written long answer:
 * it waits for the AI in phase 4).
 *
 *  - mcq / pic_mcq (picture multiple choice, the answer is the chosen letter's number 0..3): full marks if the chosen option is the correct one, else 0 (blank = 0)
 *  - short: full marks if the answer equals an accepted answer, comparing trimmed and
 *           ignoring upper/lower case, else 0 (blank = 0)
 *  - long:  blank = 0 straight away (nothing to send to the AI); otherwise null
 *  - fill_blank / match: marks per blank / per correct pair, added up and capped at max marks. ALWAYS a number (bad
 *           JSON or a missing scheme = 0), so the AI is never used for these.
 */
export function markByCode(q: CodeMarkInput): number | null {
  if (q.type === "fill_blank") return Math.min(markFillBlank(q), q.maxMarks);
  if (q.type === "match") return Math.min(markMatch(q), q.maxMarks);

  const answer = q.answerText.trim();

  if (q.type === "mcq" || q.type === "pic_mcq") {
    if (!/^\d+$/.test(answer)) return 0; // blank or nonsense
    return Number(answer) === q.correctOption ? q.maxMarks : 0;
  }

  if (q.type === "short") {
    if (answer === "") return 0;
    const wanted = answer.toLowerCase();
    return (q.acceptedAnswers ?? []).some((a) => a.trim().toLowerCase() === wanted) ? q.maxMarks : 0;
  }

  return answer === "" ? 0 : null; // long
}
