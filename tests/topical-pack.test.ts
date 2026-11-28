// Reading a topical pack (picture questions + picture mark schemes). No database needed.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseTopicalPack, questionText } from "@/lib/admin/topical-pack";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Something that passes the PNG check (signature + enough bytes). `seed` makes each one different. */
const fakePng = (seed: number) => Buffer.concat([PNG_SIGNATURE, Buffer.alloc(200, seed)]).toString("base64");

const question = (id: string, src: string, parts: { l: string; m: number }[], seed = 1) => ({
  id, n: 1, src, code: "9618/11/M/J/21", oq: 1, parts, q: [fakePng(seed), 840, 600], ms: [fakePng(seed + 100), 840, 400],
});
const packJson = (qs: unknown[], extraSubs: unknown[] = []) =>
  JSON.stringify({ chapters: [{ n: "1", name: "Information representation", subs: [{ code: "1.1", name: "Data representation", qs }, ...extraSubs] }] });
const html = (json: string) => `<!DOCTYPE html><html><body><script id="data" type="application/json">${json}</script><script>1</script></body></html>`;

describe("topical pack: reading the file", () => {
  const good = question("1.1-2021MJ11-1", "May/June 2021 · Paper 11 · Question 1", [{ l: "(c)(i)", m: 1 }, { l: "(c)(ii)", m: 3 }]);

  it("reads questions from the HTML file (and from a bare JSON file)", () => {
    for (const file of [html(packJson([good])), packJson([good])]) {
      const result = parseTopicalPack(file);
      expect(result.fatal).toBeUndefined();
      expect(result.errors).toEqual([]);
      expect(result.questions).toHaveLength(1);
      const q = result.questions[0];
      expect(q.topic).toBe("1.1 Data representation");
      expect(q.maxMarks).toBe(4); // 1 + 3
      expect(q.image.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
      expect(q.schemeImage.equals(q.image)).toBe(false); // question and scheme are different pictures
    }
  });

  it("builds the text students read: where it is from, and which parts to answer", () => {
    expect(questionText("May/June 2021 · Paper 11 · Question 1", [{ l: "(c)(i)", m: 1 }, { l: "(c)(ii)", m: 3 }])).toBe(
      "May/June 2021 · Paper 11 · Question 1\nAnswer each part and start each answer with its label: (c)(i) [1], (c)(ii) [3]",
    );
  });

  it("a question with no part letters (just a dash) only says how many marks", () => {
    expect(questionText("May/June 2024 · Paper 11 · Question 7", [{ l: "—", m: 3 }])).toBe(
      "May/June 2024 · Paper 11 · Question 7\nAnswer the question [3]",
    );
  });

  it("gives each different picture its own version, and the same picture the same version", () => {
    const a = question("a", "Src A", [{ l: "(a)", m: 1 }], 1);
    const b = question("b", "Src B", [{ l: "(a)", m: 1 }], 2);
    const c = question("c", "Src C", [{ l: "(a)", m: 1 }], 1); // same picture as a
    const versions = parseTopicalPack(packJson([a, b, c])).questions.map((q) => q.imageVersion);
    expect(versions[0]).not.toBe(versions[1]);
    expect(versions[0]).toBe(versions[2]);
  });

  it("the same paper question may appear in two different subtopics", () => {
    const other = { code: "1.2", name: "Multimedia", qs: [good] };
    const result = parseTopicalPack(packJson([good], [other]));
    expect(result.errors).toEqual([]);
    expect(result.questions.map((q) => q.topic)).toEqual(["1.1 Data representation", "1.2 Multimedia"]);
  });

  it("rejects a file that is not a topical pack", () => {
    expect(parseTopicalPack("<html><body>hello</body></html>").fatal).toContain("not a topical pack");
    expect(parseTopicalPack(html("{ not json")).fatal).toContain("not valid JSON");
    expect(parseTopicalPack(JSON.stringify({ chapters: [] })).fatal).toContain("no chapters");
    expect(parseTopicalPack(packJson([])).fatal).toContain("no questions");
  });

  it("reports every problem with where it is", () => {
    const noScheme = { ...question("1.1-A", "Src A", [{ l: "(a)", m: 1 }]), ms: undefined };
    const notPng = { ...question("1.1-B", "Src B", [{ l: "(a)", m: 1 }]), q: [Buffer.from("this is text, not a picture ".repeat(10)).toString("base64"), 1, 1] };
    const noParts = question("1.1-C", "Src C", []);
    const badMarks = question("1.1-D", "Src D", [{ l: "(a)", m: 0 }]);
    const dup1 = question("1.1-E", "Same source", [{ l: "(a)", m: 1 }]);
    const dup2 = question("1.1-F", "Same source", [{ l: "(a)", m: 1 }]);
    const result = parseTopicalPack(packJson([noScheme, notPng, noParts, badMarks, dup1, dup2]));
    expect(result.errors.join("\n")).toContain("1.1-A: mark scheme picture is missing");
    expect(result.errors.join("\n")).toContain("1.1-B: the question picture is not a PNG image");
    expect(result.errors.join("\n")).toContain("1.1-C: its parts need a label");
    expect(result.errors.join("\n")).toContain("1.1-D: its parts need a label");
    expect(result.errors.join("\n")).toContain("1.1-F: the same question appears twice");
    expect(result.errors).toHaveLength(5);
  });
});

// The real 255-question Paper 1 pack, if it is on this computer (it is skipped otherwise, e.g. on a server).
const REAL = path.resolve(__dirname, "../Topical 2021-2025/9618_P1_Topical_Practice.html");
describe.skipIf(!fs.existsSync(REAL))("the real 9618 Paper 1 pack", () => {
  it("reads all 255 questions with no problems", () => {
    const result = parseTopicalPack(fs.readFileSync(REAL, "utf8"));
    expect(result.fatal).toBeUndefined();
    expect(result.errors).toEqual([]);
    expect(result.questions).toHaveLength(255);
    expect(result.questions.reduce((sum, q) => sum + q.maxMarks, 0)).toBe(1368);
    expect(new Set(result.questions.map((q) => q.topic)).size).toBe(9); // 3 + 1 + 2 + 3 subtopics
    expect([...new Set(result.questions.map((q) => q.topic))].sort()[0]).toBe("1.1 Data representation");
    // every question text is unique inside its topic (that is what identifies it on re-upload)
    const keys = result.questions.map((q) => `${q.topic}|${q.text}`);
    expect(new Set(keys).size).toBe(keys.length);
    // no student-facing text ever says "label: —"
    expect(result.questions.filter((q) => q.text.includes("label: —"))).toEqual([]);
    expect(result.questions.filter((q) => q.text.includes("Answer the question [")).length).toBe(9);
  });
});
