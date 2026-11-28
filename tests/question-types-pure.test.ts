// fill_blank and match: CSV / form validation and marking by code. Pure code, no database.
import { describe, expect, it } from "vitest";
import { parseQuestionCsv, validateQuestionFields } from "@/lib/admin/question-validation";
import { buildTemplateCsv } from "@/lib/admin/question-template";
import { markByCode } from "@/lib/marking/mark-by-code";

const fill = { topic: "Forces", level: "AS", type: "fill_blank", question: "A is {{1}}, B is {{2}}, C is {{3}}.", max_marks: "3", blanks: "Pa\nN\nJ" };
const match = {
  topic: "Forces",
  level: "AS",
  type: "match",
  question: "Match.",
  max_marks: "3",
  items: "Force\nEnergy\nPressure",
  options: "newton\njoule\nwatt\npascal",
  correct_answer: "1=A\n2=B\n3=D",
};
const errorsOf = (fields: Record<string, string>) => {
  const r = validateQuestionFields(fields);
  return r.ok ? [] : r.errors;
};

describe("fill_blank validation", () => {
  it("accepts a good question and keeps alternatives and marks", () => {
    const r = validateQuestionFields({ ...fill, max_marks: "4", blanks: "pascal|Pa @2\nnewton|N\n J " });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.question.blankCount).toBe(3);
      expect(r.question.blanks).toEqual([
        { accepted: ["pascal", "Pa"], marks: 2 },
        { accepted: ["newton", "N"], marks: 1 },
        { accepted: ["J"], marks: 1 },
      ]);
      expect(r.question.items).toBeNull();
      expect(r.question.pairs).toBeNull();
    }
  });

  it("rejects markers that are repeated, have a gap or are missing", () => {
    expect(errorsOf({ ...fill, question: "{{1}} and {{1}}", max_marks: "2", blanks: "a\nb" }).join()).toContain("more than once");
    expect(errorsOf({ ...fill, question: "{{1}} and {{3}}", max_marks: "2", blanks: "a\nb" }).join()).toContain("no gaps");
    expect(errorsOf({ ...fill, question: "No blanks here" }).join()).toContain("at least one blank");
  });

  it("needs one blanks line per marker", () => {
    expect(errorsOf({ ...fill, blanks: "Pa\nN" }).join()).toContain("3 blank(s) but blanks has 2 line(s)");
  });

  it("rejects an empty alternative, too many blanks and marks that do not add up", () => {
    expect(errorsOf({ ...fill, blanks: "Pa||pascal\nN\nJ" }).join()).toContain("empty alternative");
    expect(errorsOf({ ...fill, blanks: "Pa|\nN\nJ" }).join()).toContain("empty alternative");
    expect(errorsOf({ ...fill, max_marks: "4" }).join()).toContain("add up to 3 but max_marks is 4");
    const many = Array.from({ length: 21 }, (_, i) => `{{${i + 1}}}`).join(" ");
    expect(errorsOf({ ...fill, question: many, max_marks: "21", blanks: Array(21).fill("x").join("\n") }).join()).toContain("at most 20");
  });
});

describe("match validation", () => {
  it("accepts a good question; two items may share a letter", () => {
    const r = validateQuestionFields({ ...match, correct_answer: "1=A\n2=A\n3=d" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.question.items).toEqual(["Force", "Energy", "Pressure"]);
      expect(r.question.options).toHaveLength(4);
      expect(r.question.pairs).toEqual([{ option: 0, marks: 1 }, { option: 0, marks: 1 }, { option: 3, marks: 1 }]);
    }
  });

  it("rejects missing, duplicated, out-of-range items and letters", () => {
    expect(errorsOf({ ...match, correct_answer: "1=A\n2=B" }).join()).toContain("no line for item 3");
    expect(errorsOf({ ...match, correct_answer: "1=A\n1=B\n2=B\n3=D" }).join()).toContain("item 1 more than once");
    expect(errorsOf({ ...match, correct_answer: "1=A\n2=B\n4=D" }).join()).toContain("no item 4");
    expect(errorsOf({ ...match, correct_answer: "1=A\n2=B\n3=E" }).join()).toContain("option E does not exist");
    expect(errorsOf({ ...match, correct_answer: "1=A\n2=B\nthree=D" }).join()).toContain("is not like 1=B");
  });

  it("checks the options count, the items and the marks", () => {
    expect(errorsOf({ ...match, options: "only one" }).join()).toContain("options needs 2 to 8");
    expect(errorsOf({ ...match, items: "" }).join()).toContain("items needs 1 to 20");
    expect(errorsOf({ ...match, max_marks: "5" }).join()).toContain("add up to 3 but max_marks is 5");
    const ok = validateQuestionFields({ ...match, max_marks: "4", correct_answer: "1=A @2\n2=B\n3=D" });
    expect(ok.ok && ok.question.pairs?.map((p) => p.marks)).toEqual([2, 1, 1]);
  });
});

describe("old types are unchanged and ignore the new cells", () => {
  it("a short question with stray blanks / items cells keeps none of them", () => {
    const r = validateQuestionFields({ topic: "T", level: "AS", type: "short", question: "q", max_marks: "1", correct_answer: "x", blanks: "junk", items: "junk" });
    expect(r.ok && r.question.blanks).toBeNull();
    expect(r.ok && r.question.items).toBeNull();
  });
  it("an unknown type names all five", () => {
    expect(errorsOf({ ...fill, type: "essay" }).join()).toContain("fill_blank or match");
  });
});

describe("CSV with the new columns", () => {
  it("the template contains one example of each type and passes validation", () => {
    const parsed = parseQuestionCsv(buildTemplateCsv(), "Physics");
    expect(parsed.errors).toEqual([]);
    expect([...new Set(parsed.questions.map((q) => q.type))].sort()).toEqual(["fill_blank", "long", "match", "mcq", "short"]);
  });

  it("reports row-numbered errors for the new types", () => {
    const csv = [
      "topic,level,type,question,max_marks,correct_answer,options,blanks,items",
      'T,AS,fill_blank,"{{1}} {{3}}",2,,,"a\nb",',
      'T,AS,match,Match,2,"1=A",\"x\ny\",,"i1\ni2"',
    ].join("\n");
    const parsed = parseQuestionCsv(csv, "Physics");
    expect(parsed.questions).toHaveLength(0);
    expect(parsed.errors.map((e) => e.row)).toEqual([2, 3]);
    expect(parsed.errors[0].message).toContain("no gaps");
    expect(parsed.errors[1].message).toContain("no line for item 2");
  });
});

describe("marking by code", () => {
  const blanks = [
    { accepted: ["pascal", "Pa"], marks: 2 },
    { accepted: ["newton", "N"], marks: 1 },
    { accepted: ["joule"], marks: 1 },
  ];
  const mark = (answerText: string, over = {}) =>
    markByCode({ type: "fill_blank", maxMarks: 4, answerText, correctOption: null, acceptedAnswers: null, blanks, ...over });

  it("fill_blank: partial marks, per-blank marks and alternatives", () => {
    expect(mark('["Pa","N","joule"]')).toBe(4);
    expect(mark('["Pa","","joule"]')).toBe(3);
    expect(mark('["wrong","N","joule"]')).toBe(2);
    expect(mark('["","",""]')).toBe(0);
  });

  it("fill_blank: trims, collapses spaces, ignores case, and nothing else", () => {
    expect(mark('["  PASCAL ","n","joule"]')).toBe(4);
    const two = [{ accepted: ["kilo gram"], marks: 1 }];
    expect(mark('["kilo    gram"]', { blanks: two, maxMarks: 1 })).toBe(1);
    expect(mark('["kilogram"]', { blanks: two, maxMarks: 1 })).toBe(0); // no equivalence
    const num = [{ accepted: ["0.5"], marks: 1 }];
    expect(mark('["1/2"]', { blanks: num, maxMarks: 1 })).toBe(0);
    expect(mark('["0.50"]', { blanks: num, maxMarks: 1 })).toBe(0);
  });

  it("fill_blank: bad JSON, wrong shape, missing and extra entries", () => {
    expect(mark("not json")).toBe(0);
    expect(mark("")).toBe(0);
    expect(mark('{"a":1}')).toBe(0);
    expect(mark('"Pa"')).toBe(0);
    expect(mark('["Pa"]')).toBe(2); // missing entries are empty
    expect(mark('["Pa","N","joule","extra","more"]')).toBe(4); // extra entries ignored
    expect(mark("[5,null,true]")).toBe(0); // not text = empty
  });

  it("fill_blank: the total is capped at max marks, and a missing scheme gives 0", () => {
    expect(mark('["Pa","N","joule"]', { maxMarks: 2 })).toBe(2);
    expect(mark('["Pa"]', { blanks: null })).toBe(0);
  });

  const pairs = [{ option: 1, marks: 1 }, { option: 0, marks: 2 }, { option: 1, marks: 1 }];
  const matchMark = (answerText: string, over = {}) =>
    markByCode({ type: "match", maxMarks: 4, answerText, correctOption: null, acceptedAnswers: null, pairs, ...over });

  it("match: partial marks, nulls, and two items on the same option", () => {
    expect(matchMark("[1,0,1]")).toBe(4);
    expect(matchMark("[1,null,1]")).toBe(2);
    expect(matchMark("[0,1,0]")).toBe(0);
    expect(matchMark("[null,null,null]")).toBe(0);
  });

  it("match: bad JSON, wrong shapes, missing / extra entries, cap", () => {
    expect(matchMark("oops")).toBe(0);
    expect(matchMark("")).toBe(0);
    expect(matchMark('{"0":1}')).toBe(0);
    expect(matchMark('["1","0","1"]')).toBe(0); // text is not an option index
    expect(matchMark("[1]")).toBe(1);
    expect(matchMark("[1,0,1,2,2,2]")).toBe(4);
    expect(matchMark("[1,0,1]", { maxMarks: 3 })).toBe(3);
    expect(matchMark("[1,0,1]", { pairs: null })).toBe(0);
  });

  it("long / short / mcq behave exactly as before", () => {
    const base = { maxMarks: 2, correctOption: 1, acceptedAnswers: ["N"] };
    expect(markByCode({ ...base, type: "mcq", answerText: "1" })).toBe(2);
    expect(markByCode({ ...base, type: "short", answerText: " n " })).toBe(2);
    expect(markByCode({ ...base, type: "long", answerText: "text" })).toBeNull();
    expect(markByCode({ ...base, type: "long", answerText: " " })).toBe(0);
  });
});
