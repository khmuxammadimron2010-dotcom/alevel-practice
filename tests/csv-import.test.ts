// Tests for the CSV reader, the question validation and the downloadable template.
// No database needed: all of this is pure code.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseCsv, toCsv } from "@/lib/admin/csv";
import { parseQuestionCsv, validateQuestionFields } from "@/lib/admin/question-validation";
import { buildTemplateCsv } from "@/lib/admin/question-template";

const HEADER = "subject,topic,level,type,question,max_marks,marking_scheme,options,correct_answer";
const SUBJECT = "Physics"; // the subject the admin "picked" in the upload dropdown

describe("CSV reader", () => {
  it("reads quoted fields with commas, quotes and line breaks", () => {
    const { rows } = parseCsv('a,"b, with comma","say ""hi""","line1\nline2"\r\nx,y,z,w\r\n');
    expect(rows).toEqual([
      ["a", "b, with comma", 'say "hi"', "line1\nline2"],
      ["x", "y", "z", "w"],
    ]);
  });

  it("handles a BOM, a missing final newline and old-Mac line endings", () => {
    expect(parseCsv("﻿a,b\rc,d").rows).toEqual([["a", "b"], ["c", "d"]]);
  });

  it("reports a quote that is never closed", () => {
    expect(parseCsv('a,"oops').error).toBeTruthy();
  });

  it("round-trips through toCsv", () => {
    const rows = [["a", 'he said "x"', "two\nlines", "plain,comma"]];
    expect(parseCsv(toCsv(rows)).rows).toEqual(rows);
  });
});

describe("question validation", () => {
  const long = { topic: "Motion", level: "as", type: "LONG", question: "Define speed.", max_marks: "2", marking_scheme: " distance / time \n\n unit m/s " };

  it("accepts a long question and cleans it up", () => {
    const r = validateQuestionFields(long);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.question.level).toBe("AS");
      expect(r.question.type).toBe("long");
      expect(r.question.points).toEqual(["distance / time", "unit m/s"]);
    }
  });

  it("needs a marking scheme for long questions", () => {
    const r = validateQuestionFields({ ...long, marking_scheme: "  " });
    expect(r.ok).toBe(false);
  });

  it("turns an mcq letter or exact text into the option index", () => {
    const mcq = { ...long, type: "mcq", options: "Speed\nVelocity\nMass", marking_scheme: "" };
    const byLetter = validateQuestionFields({ ...mcq, correct_answer: "b" });
    const byText = validateQuestionFields({ ...mcq, correct_answer: "velocity" });
    expect(byLetter.ok && byLetter.question.correctOption).toBe(1);
    expect(byText.ok && byText.question.correctOption).toBe(1);
  });

  it("rejects an mcq answer that matches no option, duplicate options and too few options", () => {
    const mcq = { ...long, type: "mcq", marking_scheme: "", options: "A1\nB1", correct_answer: "D" };
    expect(validateQuestionFields(mcq).ok).toBe(false);
    expect(validateQuestionFields({ ...mcq, options: "same\nSAME", correct_answer: "A" }).ok).toBe(false);
    expect(validateQuestionFields({ ...mcq, options: "only one", correct_answer: "A" }).ok).toBe(false);
  });

  it("needs an accepted answer for short questions and lists alternatives", () => {
    const short = { ...long, type: "short", marking_scheme: "" };
    expect(validateQuestionFields(short).ok).toBe(false);
    const ok = validateQuestionFields({ ...short, correct_answer: "newton\nN" });
    expect(ok.ok && ok.question.acceptedAnswers).toEqual(["newton", "N"]);
  });

  it("reports every problem at once", () => {
    const r = validateQuestionFields({ topic: "", level: "GCSE", type: "essay", question: "", max_marks: "0" });
    expect(!r.ok && r.errors.length).toBeGreaterThanOrEqual(5);
  });

  it("rejects an image address that is not a web address or path", () => {
    expect(validateQuestionFields({ ...long, image_url: "javascript:alert(1)" }).ok).toBe(false);
    expect(validateQuestionFields({ ...long, image_url: "https://example.com/a.png" }).ok).toBe(true);
  });
});

describe("whole-file validation", () => {
  it("accepts the downloadable template (so the template can never go stale)", () => {
    const result = parseQuestionCsv(buildTemplateCsv(), SUBJECT);
    expect(result.fatal).toBeUndefined();
    expect(result.errors).toEqual([]);
    expect(result.questions.length).toBeGreaterThanOrEqual(3);
    expect(new Set(result.questions.map((q) => q.type))).toEqual(new Set(["long", "short", "mcq", "fill_blank", "match"]));
  });

  it("the template works for ANY chosen subject (its subject cells are empty)", () => {
    expect(parseQuestionCsv(buildTemplateCsv(), "Chemistry").errors).toEqual([]);
  });

  it("reports errors with spreadsheet row numbers (header = row 1)", () => {
    const csv = [
      HEADER,
      "Physics,Motion,AS,short,Unit of force?,1,,,newton", // row 2: fine
      "Physics,Motion,AS,long,Define speed.,2,,,", // row 3: no scheme
      "Physics,Motion,B1,short,Unit of mass?,1,,,kg", // row 4: bad level
    ].join("\r\n");
    const result = parseQuestionCsv(csv, SUBJECT);
    expect(result.errors.map((e) => e.row)).toEqual([3, 4]);
  });

  it("counts a multi-line cell as ONE row", () => {
    const csv = `${HEADER}\r\n,Motion,AS,long,Q1?,2,"point one\npoint two",,\r\n,Motion,AS,long,Q2?,2,,,\r\n`;
    const result = parseQuestionCsv(csv, SUBJECT);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].row).toBe(3);
    expect(result.questions[0].points).toEqual(["point one", "point two"]);
  });

  it("flags the same question twice in one file", () => {
    const csv = [HEADER, ",Motion,AS,short,Unit of force?,1,,,N", ",motion,as,short,  UNIT OF FORCE?  ,1,,,N"].join("\n");
    const result = parseQuestionCsv(csv, SUBJECT);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ row: 3 });
    expect(result.errors[0].message).toContain("row 2");
  });

  it("rejects a bad header as a whole-file problem", () => {
    expect(parseQuestionCsv("subject,topic\nPhysics,Motion", SUBJECT).fatal).toContain("Missing required");
    expect(parseQuestionCsv(`${HEADER},colour\n`, SUBJECT).fatal).toContain("Unknown column");
    expect(parseQuestionCsv("", SUBJECT).fatal).toBeTruthy();
    expect(parseQuestionCsv(`${HEADER}\n`, SUBJECT).fatal).toContain("no questions");
  });

  it("accepts headers written as 'Max Marks' and ignores blank lines", () => {
    const csv = "Subject,Topic,Level,Type,Question,Max Marks,Correct Answer\n\n,Motion,AS,short,Unit of force?,1,N\n";
    const result = parseQuestionCsv(csv, SUBJECT);
    expect(result.fatal).toBeUndefined();
    expect(result.questions).toHaveLength(1);
  });

  it("explains an unquoted comma (too many cells)", () => {
    const csv = `${HEADER}\n,Motion,AS,short,Name, then explain,1,,,N`;
    expect(parseQuestionCsv(csv, SUBJECT).errors[0].message).toContain("quotes");
  });
});

describe("the sample files in samples/ (so they never go stale)", () => {
  const sample = (name: string) => fs.readFileSync(path.resolve(__dirname, "../samples", name), "utf8");

  it("physics-sample.csv imports cleanly into Physics", () => {
    const result = parseQuestionCsv(sample("physics-sample.csv"), "Physics");
    expect(result.fatal).toBeUndefined();
    expect(result.errors).toEqual([]);
    expect(result.questions).toHaveLength(8);
    expect(new Set(result.questions.map((q) => q.topic))).toEqual(new Set(["Motion", "Forces"]));
  });

  it("physics-sample.csv chosen under the WRONG subject is rejected at its one filled subject cell", () => {
    const result = parseQuestionCsv(sample("physics-sample.csv"), "Chemistry");
    expect(result.errors.map((e) => e.row)).toEqual([4]); // the row that says "physics"
  });

  it("physics-with-mistakes.csv fails on exactly rows 3, 4, 5 and 6", () => {
    const result = parseQuestionCsv(sample("physics-with-mistakes.csv"), "Physics");
    expect(result.errors.map((e) => e.row)).toEqual([3, 4, 5, 6]);
  });
});

describe("subject column (optional, must match the chosen subject)", () => {
  it("a blank subject cell uses the chosen subject", () => {
    const result = parseQuestionCsv(`${HEADER}\n,Motion,AS,short,Unit of force?,1,,,N`, SUBJECT);
    expect(result.errors).toEqual([]);
    expect(result.questions).toHaveLength(1);
  });

  it("the whole subject column may be missing", () => {
    const csv = "topic,level,type,question,max_marks,correct_answer\nMotion,AS,short,Unit of force?,1,N";
    const result = parseQuestionCsv(csv, SUBJECT);
    expect(result.fatal).toBeUndefined();
    expect(result.questions).toHaveLength(1);
  });

  it("a filled subject that matches is fine, ignoring capital letters and spaces", () => {
    const csv = `${HEADER}\n  pHySiCs ,Motion,AS,short,Unit of force?,1,,,N`;
    expect(parseQuestionCsv(csv, SUBJECT).errors).toEqual([]);
  });

  it("a filled subject that does NOT match is an error naming the row (typo protection)", () => {
    const csv = [
      HEADER,
      ",Motion,AS,short,Unit of force?,1,,,N", // row 2: fine (blank)
      "Physcis,Motion,AS,short,Unit of mass?,1,,,kg", // row 3: typo
      "Chemistry,Motion,AS,short,Unit of time?,1,,,s", // row 4: another subject
    ].join("\n");
    const result = parseQuestionCsv(csv, SUBJECT);
    expect(result.errors.map((e) => e.row)).toEqual([3, 4]);
    expect(result.errors[0].message).toContain('"Physcis"');
    expect(result.errors[0].message).toContain('"Physics"');
  });

  it("reports a subject mismatch together with the row's other problems", () => {
    const csv = `${HEADER}\nChemistry,Motion,B1,short,Unit?,1,,,N`;
    const rows = parseQuestionCsv(csv, SUBJECT).errors.map((e) => e.row);
    expect(rows).toEqual([2, 2]); // subject + level, both on row 2
  });
});
