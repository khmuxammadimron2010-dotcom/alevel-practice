// Validation of questions + marking schemes. Pure functions (no database), used by
// BOTH the CSV import and the single add/edit form, so the rules are the same everywhere.
//
// SUBJECTS: the admin picks the subject in a dropdown (upload page / add / edit form).
// A question therefore does not carry a subject itself; the caller knows it. In a CSV the
// "subject" column is optional: blank = use the chosen subject, filled = must match it.
import { parseCsv } from "./csv";

export const COLUMNS = [
  "subject", // optional in a CSV (see above)
  "topic",
  "level",
  "type",
  "question",
  "max_marks",
  "marking_scheme",
  "options",
  "correct_answer",
  "image_url", // optional extra: a picture shown with the question
  "blanks", // optional column: fill_blank only, one line per blank (see parseBlanks)
  "items", // optional column: match only, one numbered left-hand item per line
] as const;
export type Column = (typeof COLUMNS)[number];

/** These columns must exist in a CSV header. The others are optional columns. */
export const REQUIRED_COLUMNS: Column[] = ["topic", "level", "type", "question", "max_marks"];

/** Raw text values, exactly as typed in a CSV cell or a form field. */
export type QuestionFields = Partial<Record<Column, string>>;

/** Every question type. fill_blank and match are always marked instantly by code. */
export const QUESTION_TYPES = ["long", "short", "mcq", "fill_blank", "match"] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

/** fill_blank scheme entry for ONE blank: any of the accepted alternatives earns `marks`. */
export type BlankScheme = { accepted: string[]; marks: number };
/** match scheme entry for ONE item: choosing option number `option` (0-based) earns `marks`. */
export type PairScheme = { option: number; marks: number };

/** A question that passed validation, in the shape the database wants. */
export type ParsedQuestion = {
  topic: string; // created inside the chosen subject if it is new
  level: "AS" | "A2";
  type: QuestionType;
  text: string;
  maxMarks: number;
  imageUrl: string | null;
  options: string[] | null; // mcq and match (the lettered choices)
  points: string[] | null; // long only: one scheme point per entry
  correctOption: number | null; // mcq only: 0-based index into options
  acceptedAnswers: string[] | null; // short only
  items: string[] | null; // match only: the numbered left-hand items (student-safe)
  blankCount: number | null; // fill_blank only: number of {{n}} blanks (student-safe)
  blanks: BlankScheme[] | null; // fill_blank only: the scheme, in blank order (teacher only)
  pairs: PairScheme[] | null; // match only: the scheme, in item order (teacher only)
};

export type RowError = { row: number; message: string };

export const MAX_ROWS = 2000;
const MAX_MARKS = 100;
const MAX_OPTIONS = 8; // letters A-H
const MAX_BLANKS = 20; // blanks per fill_blank question, items per match question

/** Split a multi-line cell into trimmed, non-empty lines. */
function lines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

/** Check the lettered choices of an mcq / match question (2 to 8, none too long, no two the same). null = a problem was added to `errors`. */
function parseOptions(value: string, errors: string[]): string[] | null {
  const options = lines(value);
  if (options.length < 2 || options.length > MAX_OPTIONS) {
    errors.push(`options needs 2 to ${MAX_OPTIONS} choices, one per line (found ${options.length})`);
    return null;
  }
  if (options.some((o) => o.length > 500)) {
    errors.push("an option is longer than 500 characters");
    return null;
  }
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) {
    errors.push("two options are identical");
    return null;
  }
  return options;
}

/** A trailing " @2" on a line sets that line's marks (default 1). Returns the text before it and the marks. */
function splitMarks(line: string): { text: string; marks: number } {
  const m = /^(.*?)\s+@(\d+)$/.exec(line);
  return m ? { text: m[1].trim(), marks: Number(m[2]) } : { text: line, marks: 1 };
}

/** The {{n}} markers of a fill_blank question text, in the order they appear. */
function blankMarkers(text: string): number[] {
  return [...text.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
}

/**
 * fill_blank: the question text holds the markers {{1}}..{{n}}; `blanks` has one line per blank, in marker order.
 * A line is the accepted alternatives separated by "|", optionally followed by " @2" for that blank's marks (default 1).
 * Example line: Pa|pascal @2
 */
function parseBlanks(text: string, blanksCell: string, maxMarks: number, errors: string[]): { count: number; blanks: BlankScheme[] } | null {
  const markers = blankMarkers(text);
  if (markers.length === 0) {
    errors.push("the question needs at least one blank written as {{1}} (then {{2}}, ...)");
    return null;
  }
  if (markers.length > MAX_BLANKS) {
    errors.push(`a fill_blank question can have at most ${MAX_BLANKS} blanks (found ${markers.length})`);
    return null;
  }
  const repeated = markers.filter((n, i) => markers.indexOf(n) !== i);
  if (repeated.length > 0) {
    errors.push(`the blank {{${repeated[0]}}} is used more than once in the question`);
    return null;
  }
  const sorted = [...markers].sort((a, b) => a - b);
  const gap = sorted.findIndex((n, i) => n !== i + 1);
  if (gap !== -1) {
    errors.push(`the blanks must be numbered {{1}} to {{${markers.length}}} with no gaps (found {{${sorted[gap]}}} where {{${gap + 1}}} was expected)`);
    return null;
  }

  const blankLines = lines(blanksCell);
  if (blankLines.length !== markers.length) {
    errors.push(`blanks needs one line per blank: the question has ${markers.length} blank(s) but blanks has ${blankLines.length} line(s)`);
    return null;
  }

  const blanks: BlankScheme[] = [];
  let ok = true;
  blankLines.forEach((line, i) => {
    const { text: alternatives, marks } = splitMarks(line);
    const accepted = alternatives.split("|").map((a) => a.trim());
    if (accepted.some((a) => a === "")) {
      errors.push(`blanks line ${i + 1} has an empty alternative (write the accepted answers separated by |, e.g. Pa|pascal)`);
      ok = false;
    } else if (accepted.some((a) => a.length > 300)) {
      errors.push(`blanks line ${i + 1} has an accepted answer longer than 300 characters`);
      ok = false;
    } else if (marks < 1 || marks > MAX_MARKS) {
      errors.push(`blanks line ${i + 1} has marks outside 1 to ${MAX_MARKS}`);
      ok = false;
    } else {
      blanks.push({ accepted, marks });
    }
  });
  if (!ok) return null;

  const total = blanks.reduce((sum, b) => sum + b.marks, 0);
  if (maxMarks > 0 && total !== maxMarks) {
    errors.push(`the blanks' marks add up to ${total} but max_marks is ${maxMarks} (each blank is worth 1 unless you add @n)`);
    return null;
  }
  return { count: markers.length, blanks };
}

/**
 * match: `items` = one numbered left-hand item per line, `options` = the lettered choices, `correct_answer` = one line per item
 * like "1=B" (optionally "1=B @2" for that item's marks, default 1). Two items may have the same correct letter.
 */
function parseMatch(
  fields: { items: string; options: string; correct: string },
  maxMarks: number,
  errors: string[],
): { items: string[]; options: string[]; pairs: PairScheme[] } | null {
  const before = errors.length;
  const items = lines(fields.items);
  if (items.length < 1 || items.length > MAX_BLANKS) {
    errors.push(`items needs 1 to ${MAX_BLANKS} lines, one per item (found ${items.length})`);
  } else if (items.some((i) => i.length > 500)) {
    errors.push("an item is longer than 500 characters");
  }
  const options = parseOptions(fields.options, errors);
  if (errors.length > before || !options) return null;

  const answerLines = lines(fields.correct);
  const chosen = new Map<number, PairScheme>(); // item number (1-based) -> scheme
  for (const line of answerLines) {
    const { text, marks } = splitMarks(line);
    const m = /^(\d+)\s*=\s*([A-Za-z])$/.exec(text);
    if (!m) {
      errors.push(`correct_answer line "${line}" is not like 1=B (item number, =, option letter)`);
      continue;
    }
    const itemNumber = Number(m[1]);
    const option = m[2].toUpperCase().charCodeAt(0) - 65;
    if (itemNumber < 1 || itemNumber > items.length) {
      errors.push(`correct_answer line "${line}": there is no item ${itemNumber} (items are numbered 1 to ${items.length})`);
    } else if (option >= options.length) {
      errors.push(`correct_answer line "${line}": option ${m[2].toUpperCase()} does not exist (use A-${String.fromCharCode(64 + options.length)})`);
    } else if (marks < 1 || marks > MAX_MARKS) {
      errors.push(`correct_answer line "${line}": marks must be 1 to ${MAX_MARKS}`);
    } else if (chosen.has(itemNumber)) {
      errors.push(`correct_answer gives item ${itemNumber} more than once`);
    } else {
      chosen.set(itemNumber, { option, marks });
    }
  }
  if (errors.length > before) return null;

  const missing = items.map((_, i) => i + 1).filter((n) => !chosen.has(n));
  if (missing.length > 0) {
    errors.push(`correct_answer has no line for item ${missing.join(", ")} (one line per item, like 1=B)`);
    return null;
  }
  const pairs = items.map((_, i) => chosen.get(i + 1) as PairScheme); // in item order
  const total = pairs.reduce((sum, p) => sum + p.marks, 0);
  if (maxMarks > 0 && total !== maxMarks) {
    errors.push(`the items' marks add up to ${total} but max_marks is ${maxMarks} (each item is worth 1 unless you add @n)`);
    return null;
  }
  return { items, options, pairs };
}

/**
 * Check one question (the subject is checked by the caller). Returns the cleaned
 * question, or EVERY problem found (so the admin can fix a row in one go).
 */
export function validateQuestionFields(
  fields: QuestionFields,
  // true for a question whose official scheme is a PICTURE: its text scheme may then stay empty
  settings: { schemeIsImage?: boolean } = {},
): { ok: true; question: ParsedQuestion } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const get = (name: Column) => (fields[name] ?? "").trim();

  const topic = get("topic");
  if (!topic) errors.push("topic is empty");
  else if (topic.length > 100) errors.push("topic is longer than 100 characters");

  const levelText = get("level").toUpperCase();
  const level = levelText === "AS" || levelText === "A2" ? levelText : null;
  if (!level) errors.push(`level must be AS or A2 (got "${get("level")}")`);

  const typeText = get("type").toLowerCase();
  const type = (QUESTION_TYPES as readonly string[]).includes(typeText) ? (typeText as QuestionType) : null;
  if (!type) errors.push(`type must be long, short, mcq, fill_blank or match (got "${get("type")}")`);

  const text = get("question");
  if (!text) errors.push("question is empty");
  else if (text.length > 5000) errors.push("question is longer than 5000 characters");

  let maxMarks = 0;
  const marksText = get("max_marks");
  if (!/^\d+$/.test(marksText) || Number(marksText) < 1 || Number(marksText) > MAX_MARKS) {
    errors.push(`max_marks must be a whole number from 1 to ${MAX_MARKS} (got "${marksText}")`);
  } else {
    maxMarks = Number(marksText);
  }

  let imageUrl: string | null = null;
  const imageText = get("image_url");
  if (imageText) {
    if (imageText.length > 500 || !/^(https?:\/\/|\/)\S+$/.test(imageText)) {
      errors.push("image_url must be a web address (https://...) or a path starting with /");
    } else {
      imageUrl = imageText;
    }
  }

  // --- type-specific parts -------------------------------------------------
  let options: string[] | null = null;
  let points: string[] | null = null;
  let correctOption: number | null = null;
  let acceptedAnswers: string[] | null = null;
  let items: string[] | null = null;
  let blankCount: number | null = null;
  let blanks: BlankScheme[] | null = null;
  let pairs: PairScheme[] | null = null;

  if (type === "long") {
    points = lines(fields.marking_scheme ?? "");
    if (points.length === 0 && settings.schemeIsImage) {
      points = null; // the official scheme picture is the scheme
    } else if (points.length === 0) {
      errors.push("marking_scheme is empty (a long question needs at least one scheme point, one per line)");
    } else if (points.some((p) => p.length > 1000)) {
      errors.push("a marking scheme point is longer than 1000 characters");
    }
  }

  if (type === "short") {
    acceptedAnswers = lines(fields.correct_answer ?? "");
    if (acceptedAnswers.length === 0) {
      errors.push("correct_answer is empty (a short question needs the accepted answer; put each alternative on its own line)");
    } else if (acceptedAnswers.some((a) => a.length > 300)) {
      errors.push("an accepted answer is longer than 300 characters");
    }
  }

  if (type === "mcq") {
    options = parseOptions(fields.options ?? "", errors);

    const answer = get("correct_answer");
    if (!answer) {
      errors.push("correct_answer is empty (give the correct option's letter, e.g. B, or its exact text)");
    } else if (options) {
      // Option text wins; otherwise a single letter A, B, C... means the 1st, 2nd, 3rd option.
      let index = options.findIndex((o) => o.toLowerCase() === answer.toLowerCase());
      if (index === -1 && /^[A-Za-z]$/.test(answer)) {
        index = answer.toUpperCase().charCodeAt(0) - 65;
        if (index >= options.length) index = -1;
      }
      if (index === -1) {
        const last = String.fromCharCode(64 + options.length);
        errors.push(`correct_answer "${answer}" matches no option (use a letter A-${last} or the exact option text)`);
      } else {
        correctOption = index;
      }
    }
  }

  if (type === "fill_blank") {
    const parsed = parseBlanks(text, fields.blanks ?? "", maxMarks, errors);
    if (parsed) {
      blankCount = parsed.count;
      blanks = parsed.blanks;
    }
  }

  if (type === "match") {
    const parsed = parseMatch({ items: fields.items ?? "", options: fields.options ?? "", correct: fields.correct_answer ?? "" }, maxMarks, errors);
    if (parsed) {
      items = parsed.items;
      options = parsed.options;
      pairs = parsed.pairs;
    }
  }

  if (errors.length > 0 || !level || !type) return { ok: false, errors };
  return {
    ok: true,
    question: { topic, level, type, text, maxMarks, imageUrl, options, points, correctOption, acceptedAnswers, items, blankCount, blanks, pairs },
  };
}

// --- whole CSV files -----------------------------------------------------------

export type CsvParseResult = {
  questions: ParsedQuestion[];
  errors: RowError[];
  /** A problem with the file as a whole (bad header, too big...). Nothing else is checked then. */
  fatal?: string;
};

/** "Max Marks" / "max-marks" / "MAX_MARKS" all mean max_marks. */
function normaliseHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/**
 * Read and validate a whole CSV for the subject the admin chose (`subjectName`).
 * Row numbers match a spreadsheet: row 1 is the header, the first question is row 2.
 *
 * Subject column: blank = use the chosen subject. Filled = must match the chosen subject
 * (ignoring capital letters), otherwise that row is an error. This stops a typo such as
 * "Physcis" from silently creating a new subject.
 */
export function parseQuestionCsv(csvText: string, subjectName: string): CsvParseResult {
  const parsed = parseCsv(csvText);
  if (parsed.error) return { questions: [], errors: [], fatal: parsed.error };

  const rows = parsed.rows;
  const headerRow = rows[0];
  if (!headerRow || headerRow.every((h) => h.trim() === "")) {
    return { questions: [], errors: [], fatal: "The file is empty. The first row must be the column names." };
  }

  // --- header ---
  const header = headerRow.map(normaliseHeader);
  const problems: string[] = [];
  const unknown = header.filter((h) => h !== "" && !(COLUMNS as readonly string[]).includes(h));
  if (unknown.length > 0) problems.push(`Unknown column(s): ${unknown.join(", ")}.`);
  const duplicated = header.filter((h, i) => h !== "" && header.indexOf(h) !== i);
  if (duplicated.length > 0) problems.push(`Column(s) listed twice: ${[...new Set(duplicated)].join(", ")}.`);
  const missing = REQUIRED_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length > 0) problems.push(`Missing required column(s): ${missing.join(", ")}.`);
  if (problems.length > 0) {
    return {
      questions: [],
      errors: [],
      fatal:
        `The header row (row 1) is not right. ${problems.join(" ")} ` +
        `Make sure the file is a comma-separated .csv — download the template to see the exact columns.`,
    };
  }

  if (rows.length - 1 > MAX_ROWS) {
    return {
      questions: [],
      errors: [],
      fatal: `The file has more than ${MAX_ROWS} rows. Please split it into smaller files.`,
    };
  }

  // --- data rows ---
  const questions: ParsedQuestion[] = [];
  const errors: RowError[] = [];
  const seen = new Map<string, number>(); // duplicate detection inside the file -> row number

  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r];
    if (cells.every((c) => c.trim() === "")) continue; // blank line: skip
    const rowNumber = r + 1;

    // More cells than headers usually means an unquoted comma inside a cell.
    if (cells.length > header.length && cells.slice(header.length).some((c) => c.trim() !== "")) {
      errors.push({
        row: rowNumber,
        message: `has ${cells.length} cells but the header has ${header.length} columns (a cell containing a comma must be wrapped in "quotes")`,
      });
      continue;
    }

    const fields: QuestionFields = {};
    header.forEach((name, i) => {
      if (name) fields[name as Column] = cells[i] ?? "";
    });

    const rowErrors: string[] = [];

    // The subject cell may be blank, but if it is filled it must be the chosen subject.
    const subjectCell = (fields.subject ?? "").trim();
    if (subjectCell && subjectCell.toLowerCase() !== subjectName.trim().toLowerCase()) {
      rowErrors.push(
        `subject "${subjectCell}" does not match the subject chosen for this upload ("${subjectName}"). Leave the subject cell empty, or fix it`,
      );
    }

    const result = validateQuestionFields(fields);
    if (!result.ok) rowErrors.push(...result.errors);
    if (rowErrors.length > 0) {
      for (const message of rowErrors) errors.push({ row: rowNumber, message });
      continue;
    }
    if (!result.ok) continue; // (unreachable; narrows the type)

    // Same topic + level + wording twice in one file = an ambiguous upload.
    const q = result.question;
    const key = [q.topic, q.level, q.text].map((s) => s.toLowerCase()).join("\u0000");
    const firstRow = seen.get(key);
    if (firstRow !== undefined) {
      errors.push({ row: rowNumber, message: `is the same question (same topic, level and wording) as row ${firstRow}` });
      continue;
    }
    seen.set(key, rowNumber);
    questions.push(q);
  }

  if (questions.length === 0 && errors.length === 0) {
    return { questions, errors, fatal: "The file has a header row but no questions." };
  }
  return { questions, errors };
}
