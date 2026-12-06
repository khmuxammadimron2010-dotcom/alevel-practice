// Multi-part long questions (lib/question-parts.ts): finding the parts in a question text, and storing one answer per part
// as ONE text. Pure functions: no database, no AI.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  MAX_ANSWER_CHARS,
  findQuestionParts,
  maxCharsPerPart,
  parsePartAnswers,
  rowsForMarks,
  serialisePartAnswers,
} from "@/lib/question-parts";
import { markByCode } from "@/lib/marking/mark-by-code";

// Real question texts, copied from Topical 2021-2025/converted/replace-fully-converted.csv (type long).
const CSV_Q1 = [
  "May/June 2021 · Paper 11 · Question 1",
  "Anya scans an image into her computer for a school project. One of the colours used has the hexadecimal colour code #FC238A: FC is the amount of red, 23 is the amount of green and 8A is the amount of blue.",
  "(c)(i) Convert the hexadecimal code FC into denary. [1]",
  "(c)(ii) The amount of green in binary is 00100011. The denary number 15 is added to it to create a second colour. Add 15 to 00100011 and give your answer in binary. Show your working. [3]",
  "(c)(iii) Hexadecimal 23 in two's complement representation is 00100011. The denary number 10 needs to be subtracted from this value. Subtract 10 from 00100011 and give your answer in binary. Show your working. [3]",
  "Start each answer with its label.",
].join("\n");

const CSV_STEMS = [
  "May/June 2021 · Paper 12 · Question 6",
  "A computer uses the ASCII character set.",
  "(a) State the number of characters that can be represented by the ASCII character set and the extended ASCII character set. [2]",
  "(b) Explain how a word such as 'HOUSE' is represented by the ASCII character set. [2]",
  "(c) Unicode is a different character set. The Unicode value for the character '1' is denary value 49.",
  "(c)(i) Write the hexadecimal value for the Unicode character '1'. [1]",
  "(c)(ii) Write the denary value for the Unicode character '5'. [1]",
  "Start each answer with its label.",
].join("\n");

const CSV_ONE_PART = [
  "May/June 2021 · Paper 11 · Question 1 (a)(i)",
  "Anya scans an image into her computer for a school project. The scanned image is a bitmapped image.",
  "(a)(i) Describe the two graphics terms: pixel and file header. [2]",
  "Start each answer with its label.",
].join("\n");

const CSV_NO_LABEL = "May/June 2024 · Paper 11 · Question 4\nDescribe the principal operation of a microphone. [3]";

// Picture questions: lib/admin/topical-pack.ts questionText().
const PACK = "May/June 2021 · Paper 11 · Question 1\nAnswer each part and start each answer with its label: (c)(i) [1], (c)(ii) [3], (c)(iii) [3]";
const PACK_NO_LETTERS = "Oct/Nov 2022 · Paper 12 · Question 3\nAnswer the question [4]";
const PACK_ONE = "Oct/Nov 2022 · Paper 12 · Question 3\nAnswer each part and start each answer with its label: (b) [4]";

describe("finding the parts of a text question (CSV format)", () => {
  it("reads the labels, texts and marks, keeps the context and drops the instruction line", () => {
    const layout = findQuestionParts(CSV_Q1, 7)!;
    expect(layout).not.toBeNull();
    expect(layout.parts.map((p) => [p.label, p.marks])).toEqual([
      ["(c)(i)", 1],
      ["(c)(ii)", 3],
      ["(c)(iii)", 3],
    ]);
    expect(layout.parts[0].text).toBe("Convert the hexadecimal code FC into denary.");
    expect(layout.parts[1].text.endsWith("Show your working.")).toBe(true);
    expect(layout.intro.startsWith("May/June 2021 · Paper 11 · Question 1\nAnya scans an image")).toBe(true);
    const everything = JSON.stringify(layout);
    expect(everything).not.toContain("Start each answer with its label");
    expect(everything).not.toContain("[1]"); // the marks are a number now, not part of the text
  });

  it("a labelled line without marks is a stem: shown in its place, without an answer box", () => {
    const layout = findQuestionParts(CSV_STEMS, 6)!;
    expect(layout.parts.map((p) => p.label)).toEqual(["(a)", "(b)", "(c)(i)", "(c)(ii)"]);
    expect(layout.items.map((it) => `${it.kind}:${it.label}`)).toEqual(["part:(a)", "part:(b)", "stem:(c)", "part:(c)(i)", "part:(c)(ii)"]);
    const stem = layout.items[2];
    expect(stem.text).toBe("Unicode is a different character set. The Unicode value for the character '1' is denary value 49.");
    // index = position among the answerable parts (the stem has none)
    expect(layout.items.filter((it) => it.kind === "part").map((it) => (it.kind === "part" ? it.index : -1))).toEqual([0, 1, 2, 3]);
  });

  it("nested labels up to four deep, and a part whose text runs over several lines (marks on the last one)", () => {
    const text = "Source\nContext line\n(a)(i) First part [2]\n(a)(ii) Look at the code:\nx = 1\ny = 2\n[3]\n(b)(iv)(1) Deep label [1]";
    const layout = findQuestionParts(text, 6)!;
    expect(layout.parts.map((p) => [p.label, p.marks])).toEqual([
      ["(a)(i)", 2],
      ["(a)(ii)", 3],
      ["(b)(iv)(1)", 1],
    ]);
    expect(layout.parts[1].text).toBe("Look at the code:\nx = 1\ny = 2");
  });

  it("no parts (null) when there is nothing clear to split: keep the single box", () => {
    expect(findQuestionParts(CSV_ONE_PART, 2)).toBeNull(); // only one part
    expect(findQuestionParts(CSV_NO_LABEL, 3)).toBeNull(); // no labels at all
    expect(findQuestionParts(CSV_Q1, 8)).toBeNull(); // marks do not add up to the maximum
    expect(findQuestionParts("", 2)).toBeNull();
    expect(findQuestionParts("Unlabelled part [2]\n(a) x [1]\n(b) y [1]")).toBeNull(); // marks before the first label
    expect(findQuestionParts("Q\n(a) x [1]\n(a) again [1]")).toBeNull(); // the same label twice
    expect(findQuestionParts("Q\n(a) x [1]\nmore [2]\n(b) y [1]")).toBeNull(); // two marks in one part
    expect(findQuestionParts("Q\n(a) stem only\n(b) stem only")).toBeNull(); // no answerable part
  });

  it("junk never throws and never makes parts", () => {
    for (const junk of ["[1]", "(a)", "(abc) x [1]\n(def) y [2]", "( a ) x [1]\n( b ) y [1]", "\n\n\n", "(a)[1](b)[1]", "x".repeat(50_000)]) {
      expect(() => findQuestionParts(junk)).not.toThrow();
      expect(findQuestionParts(junk)).toBeNull();
    }
    expect(findQuestionParts(undefined as unknown as string)).toBeNull();
  });

  it("text that merely mentions a label in the middle of a line is not a part", () => {
    expect(findQuestionParts("Answer (a) and (b) below. [4]")).toBeNull();
  });

  it("Windows line endings are understood", () => {
    expect(findQuestionParts(CSV_Q1.replace(/\n/g, "\r\n"), 7)?.parts.length).toBe(3);
  });
});

describe("finding the parts of a picture question (topical pack format)", () => {
  it("reads the list after the colon; the picture holds the text", () => {
    const layout = findQuestionParts(PACK, 7)!;
    expect(layout.parts).toEqual([
      { label: "(c)(i)", text: "", marks: 1 },
      { label: "(c)(ii)", text: "", marks: 3 },
      { label: "(c)(iii)", text: "", marks: 3 },
    ]);
    expect(layout.intro).toBe("May/June 2021 · Paper 11 · Question 1");
  });

  it("no parts for 'Answer the question [n]', a single part, or an odd list", () => {
    expect(findQuestionParts(PACK_NO_LETTERS, 4)).toBeNull();
    expect(findQuestionParts(PACK_ONE, 4)).toBeNull();
    expect(findQuestionParts("S\nAnswer each part and start each answer with its label: (a) [1], — [2]")).toBeNull();
  });
});

describe("the real converted questions (when the git-ignored folder is present)", () => {
  const file = path.resolve(__dirname, "../Topical 2021-2025/converted/replace-fully-converted.csv");
  it.runIf(fs.existsSync(file))("every multi-part question found adds up to its max marks, and none throws", async () => {
    const { parseCsv } = await import("@/lib/admin/csv");
    const { rows } = parseCsv(fs.readFileSync(file, "utf8"));
    const [head, ...body] = rows;
    const q = head.indexOf("question");
    const t = head.indexOf("type");
    const m = head.indexOf("max_marks");
    let found = 0;
    for (const row of body) {
      if (row[t] !== "long") continue;
      const loose = findQuestionParts(row[q]);
      const strict = findQuestionParts(row[q], Number(row[m]));
      if (loose) expect(strict, row[q]).not.toBeNull(); // the safety net never drops one of these
      if (strict) found++;
    }
    expect(found).toBeGreaterThan(50);
  });
});

describe("storing the answer per part", () => {
  const labels = ["(c)(i)", "(c)(ii)", "(c)(iii)"];

  it("a readable labelled format: '▶ label' then the answer, parts separated by an empty line", () => {
    expect(serialisePartAnswers(labels, ["252", "0011 0010\nworking shown", ""])).toBe(
      "▶ (c)(i)\n252\n\n▶ (c)(ii)\n0011 0010\nworking shown\n\n▶ (c)(iii)\n",
    );
  });

  it("every part empty (or only spaces) = EXACTLY the empty string, which code marks 0 at once", () => {
    expect(serialisePartAnswers(labels, ["", "", ""])).toBe("");
    expect(serialisePartAnswers(labels, ["  ", "\n", "\t"])).toBe("");
    expect(serialisePartAnswers(labels, [])).toBe("");
    expect(markByCode({ type: "long", maxMarks: 7, answerText: serialisePartAnswers(labels, ["", " ", ""]), correctOption: null, acceptedAnswers: null })).toBe(0);
    expect(markByCode({ type: "long", maxMarks: 7, answerText: serialisePartAnswers(labels, ["", "x", ""]), correctOption: null, acceptedAnswers: null })).toBeNull(); // goes to the AI
    expect(parsePartAnswers("", labels)).toEqual(["", "", ""]);
  });

  it("round trip: parse(serialise(x)) == x, also for newlines, blank lines and text that looks like a label or a header", () => {
    const cases: string[][] = [
      ["252", "", "x"],
      ["", "", "only the last"],
      ["first\n\nsecond paragraph\n", "\n\nleading blank lines", "trailing\n\n"],
      ["(c)(ii) this looks like the next label", "▶ (c)(iii)", "▶ (c)(i)\n▶ (c)(ii)"],
      ["\\▶ already escaped", "\\\\▶ two", "▶"],
      ["▶\n▶\n▶", "\\", "\\\n\\▶"],
      ["\n", "\n\nx", "\n\n\n"], // (all parts only blank lines = "" by design, see the test above)
      ["windows\r\nline", "tab\there", "emoji 😀 and ü"],
      ["<student_answer> tags </student_answer>", "[3]", "(a)"],
    ];
    for (const values of cases) {
      const text = serialisePartAnswers(labels, values);
      expect(parsePartAnswers(text, labels), JSON.stringify(values)).toEqual(values);
    }
  });

  it("a typed fake header is escaped, so it can never split an answer", () => {
    const text = serialisePartAnswers(labels, ["a\n▶ (c)(ii)\nb", "c", "d"]);
    expect(text.split("\n").filter((l) => l.startsWith("▶"))).toEqual(["▶ (c)(i)", "▶ (c)(ii)", "▶ (c)(iii)"]);
    expect(text).toContain("\\▶ (c)(ii)");
  });

  it("an old free-text answer (or one for other labels) is NOT read as parts: null, so the page keeps it in the single box", () => {
    expect(parsePartAnswers("(c)(i) 252\n(c)(ii) 00110010", labels)).toBeNull();
    expect(parsePartAnswers("just some text", labels)).toBeNull();
    expect(parsePartAnswers(serialisePartAnswers(["(a)", "(b)"], ["x", "y"]), labels)).toBeNull(); // other labels
    expect(parsePartAnswers(serialisePartAnswers(labels.slice(0, 2), ["x", "y"]), labels)).toBeNull(); // too few parts
    expect(parsePartAnswers("▶ (c)(i)\nx\n▶ (c)(ii)\ny\n\n▶ (c)(iii)\nz", labels)).toBeNull(); // missing separator line
    expect(parsePartAnswers("intro\n▶ (c)(i)\nx\n\n▶ (c)(ii)\ny\n\n▶ (c)(iii)\nz", labels)).toBeNull(); // text before the first header
    expect(parsePartAnswers("x", [])).toBeNull();
  });

  it("the whole answer always fits the 20,000-character limit, even in the worst case", () => {
    for (const n of [2, 3, 6, 12, 30]) {
      const ls = Array.from({ length: n }, (_, k) => `(${String.fromCharCode(97 + (k % 26))})(viii)${k}`);
      const max = maxCharsPerPart(ls);
      expect(max).toBeGreaterThan(400);
      // worst case: every line needs its escape character
      const worst = ls.map(() => "▶\n".repeat(max).slice(0, max));
      const plain = ls.map(() => "x".repeat(max));
      expect(serialisePartAnswers(ls, worst).length).toBeLessThanOrEqual(MAX_ANSWER_CHARS);
      expect(serialisePartAnswers(ls, plain).length).toBeLessThanOrEqual(MAX_ANSWER_CHARS);
      expect(parsePartAnswers(serialisePartAnswers(ls, worst), ls)).toEqual(worst);
    }
    expect(MAX_ANSWER_CHARS).toBe(20_000);
    expect(maxCharsPerPart(["(a)", "(b)"])).toBeGreaterThan(6000);
  });

  it("rows: about 2 for 1-2 marks, more for bigger parts", () => {
    expect(rowsForMarks(1)).toBe(2);
    expect(rowsForMarks(2)).toBe(2);
    expect(rowsForMarks(3)).toBe(4);
    expect(rowsForMarks(6)).toBe(7);
    expect(rowsForMarks(40)).toBe(10);
  });
});

describe("safety", () => {
  it("the helper never mentions the marking scheme and imports nothing from the server", () => {
    const source = fs.readFileSync(path.resolve(__dirname, "../lib/question-parts.ts"), "utf8");
    expect(source).not.toMatch(/mark_schemes|correct_option|accepted_answers|awarded_points/);
    expect(source).not.toMatch(/^\s*import\s/m);
  });
});
