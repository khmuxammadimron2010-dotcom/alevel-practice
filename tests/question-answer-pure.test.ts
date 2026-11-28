// lib/question-answer.ts: how fill_blank / match answers are written down, read back leniently and shown. Pure code, no database.
import { describe, expect, it } from "vitest";
import {
  MAX_BLANK_CHARS,
  answerShape,
  describeFillAnswer,
  describeMatchAnswer,
  isAnswered,
  parseFillAnswer,
  parseMatchAnswer,
  serialiseFillAnswer,
  serialiseMatchAnswer,
  splitBlankText,
} from "@/lib/question-answer";

describe("fill_blank answers", () => {
  it("round trips", () => {
    expect(parseFillAnswer(serialiseFillAnswer(["Pa", "", "N"]), 3)).toEqual(["Pa", "", "N"]);
  });

  it("is lenient: bad JSON, wrong kinds and wrong lengths never throw", () => {
    expect(parseFillAnswer("", 2)).toEqual(["", ""]);
    expect(parseFillAnswer("{{not json", 2)).toEqual(["", ""]);
    expect(parseFillAnswer('{"a":1}', 2)).toEqual(["", ""]);
    expect(parseFillAnswer('["a",1,null]', 3)).toEqual(["a", "", ""]);
    expect(parseFillAnswer('["a"]', 3)).toEqual(["a", "", ""]); // padded
    expect(parseFillAnswer('["a","b","c"]', 2)).toEqual(["a", "b"]); // cut
    expect(parseFillAnswer('["a","b"]')).toEqual(["a", "b"]); // no count: as it is
  });

  it("keeps quotes, brackets and unicode exactly", () => {
    const values = ['say "hi"', "[1,2]", "{{1}}", "π ≈ 3.14", "line\nbreak"];
    expect(parseFillAnswer(serialiseFillAnswer(values), 5)).toEqual(values);
  });
});

describe("match answers", () => {
  it("round trips and keeps null as 'not answered'", () => {
    expect(parseMatchAnswer(serialiseMatchAnswer([1, null, 0]), 3)).toEqual([1, null, 0]);
  });

  it("is lenient: anything that is not a whole number >= 0 counts as not answered", () => {
    expect(parseMatchAnswer("", 2)).toEqual([null, null]);
    expect(parseMatchAnswer("nope", 2)).toEqual([null, null]);
    expect(parseMatchAnswer('[1.5,-1,"2",true]', 4)).toEqual([null, null, null, null]);
    expect(parseMatchAnswer("[2]", 3)).toEqual([2, null, null]);
    expect(parseMatchAnswer("[0,1,2,3]", 2)).toEqual([0, 1]);
  });
});

describe("isAnswered", () => {
  it("long / short / mcq", () => {
    expect(isAnswered("long", "  ")).toBe(false);
    expect(isAnswered("long", "text")).toBe(true);
    expect(isAnswered("short", "")).toBe(false);
    expect(isAnswered("mcq", "0")).toBe(true);
    expect(isAnswered("mcq", "")).toBe(false);
  });

  it("fill_blank counts as answered when ANY blank has text", () => {
    expect(isAnswered("fill_blank", "")).toBe(false);
    expect(isAnswered("fill_blank", '["",""]')).toBe(false);
    expect(isAnswered("fill_blank", '["  ",""]')).toBe(false);
    expect(isAnswered("fill_blank", '["","x"]')).toBe(true);
    expect(isAnswered("fill_blank", "garbage")).toBe(false);
  });

  it("match counts as answered when ANY item has a choice (choice 0 counts)", () => {
    expect(isAnswered("match", "")).toBe(false);
    expect(isAnswered("match", "[null,null]")).toBe(false);
    expect(isAnswered("match", "[null,0]")).toBe(true);
    expect(isAnswered("match", "[null,null")).toBe(false);
  });
});

describe("answerShape (the server's first look at a saved answer)", () => {
  it("recognises the shapes", () => {
    expect(answerShape("")).toBe("empty");
    expect(answerShape('["a","b"]')).toBe("strings");
    expect(answerShape('["",""]')).toBe("strings");
    expect(answerShape("[0,null,3]")).toBe("numbers");
    expect(answerShape("[null,null]")).toBe("numbers");
  });

  it("refuses everything else", () => {
    expect(answerShape("hello")).toBe("none");
    expect(answerShape("{}")).toBe("none");
    expect(answerShape('["a",1]')).toBe("none"); // mixed
    expect(answerShape('[1.5]')).toBe("none");
    expect(answerShape("[-1]")).toBe("none");
    expect(answerShape("[100]")).toBe("none");
    expect(answerShape('[{"a":1}]')).toBe("none");
    expect(answerShape(JSON.stringify(["x".repeat(MAX_BLANK_CHARS + 1)]))).toBe("none"); // one blank too long
    expect(answerShape(JSON.stringify(Array(41).fill("a")))).toBe("none"); // too many entries
    expect(answerShape(JSON.stringify(["x".repeat(MAX_BLANK_CHARS)]))).toBe("strings"); // exactly the limit
    expect(answerShape(JSON.stringify(Array(40).fill('"'.repeat(MAX_BLANK_CHARS))))).toBe("none"); // whole JSON too big (every quote is escaped, so it doubles)
  });
});

describe("splitBlankText", () => {
  it("cuts the text at each marker", () => {
    expect(splitBlankText("Pressure is {{1}} and force is {{2}}.", 2)).toEqual([
      { kind: "text", text: "Pressure is " },
      { kind: "blank", index: 0 },
      { kind: "text", text: " and force is " },
      { kind: "blank", index: 1 },
      { kind: "text", text: "." },
    ]);
  });

  it("a marker at the very start or end, and blanks next to each other", () => {
    expect(splitBlankText("{{1}}{{2}}", 2)).toEqual([{ kind: "blank", index: 0 }, { kind: "blank", index: 1 }]);
  });

  it("markers out of order keep reading order but their own number", () => {
    expect(splitBlankText("{{2}} then {{1}}", 2).filter((p) => p.kind === "blank")).toEqual([{ kind: "blank", index: 1 }, { kind: "blank", index: 0 }]);
  });

  it("unusable markers stay plain text; missing blanks are added at the end", () => {
    // {{9}} is above the count, {{0}} is below 1, the second {{1}} is a repeat.
    const parts = splitBlankText("a {{9}} b {{0}} c {{1}} d {{1}}", 2);
    expect(parts.filter((p) => p.kind === "blank")).toEqual([{ kind: "blank", index: 0 }, { kind: "blank", index: 1 }]);
    expect(parts.filter((p) => p.kind === "text").map((p) => (p as { text: string }).text).join("")).toContain("{{9}}");
    expect(parts[parts.length - 1]).toEqual({ kind: "blank", index: 1 }); // {{2}} was missing: added last
  });

  it("html in the text is just text (the page renders it as React text)", () => {
    expect(splitBlankText("<b>x</b> {{1}}", 1)[0]).toEqual({ kind: "text", text: "<b>x</b> " });
  });

  it("text without any marker and count 0 is one text part", () => {
    expect(splitBlankText("Nothing here", 0)).toEqual([{ kind: "text", text: "Nothing here" }]);
  });
});

describe("describing an answer to a person", () => {
  it("fill_blank: numbered lines, empty blanks said so, bad JSON does not throw", () => {
    expect(describeFillAnswer('["Pa","","N"]', 3)).toEqual(["1. Pa", "2. (left empty)", "3. N"]);
    expect(describeFillAnswer("junk", 2)).toEqual(["1. (left empty)", "2. (left empty)"]);
  });

  it("match: item, its text, and the chosen letter with the choice", () => {
    expect(describeMatchAnswer("[2,null]", ["Force", "Energy"], ["newton", "joule", "pascal"])).toEqual([
      "Item 1 (Force) → C. pascal",
      "Item 2 (Energy) → no answer",
    ]);
    expect(describeMatchAnswer("[7]", ["Force"], ["newton"])).toEqual(["Item 1 (Force) → no answer"]); // a choice that does not exist
    expect(describeMatchAnswer("junk", ["Force"], ["newton"])).toEqual(["Item 1 (Force) → no answer"]);
  });
});
