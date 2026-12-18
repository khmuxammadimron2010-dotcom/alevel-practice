import { describe, expect, it } from "vitest";
import { compareTopics, paperOf, parsePaperFilter, sortTopics } from "@/lib/student/topic-order";

describe("topic order and paper filter", () => {
  it("sorts chapters numerically, not as text", () => {
    const names = ["10 Infectious disease", "2 Biological molecules", "1 Cell structure", "11 Immunity", "9 Gas exchange"];
    expect(sortTopics(names.map((name) => ({ name }))).map((t) => t.name)).toEqual(["1 Cell structure", "2 Biological molecules", "9 Gas exchange", "10 Infectious disease", "11 Immunity"]);
  });
  it("sorts sub-topics after their chapter and in order (1.1, 1.2, 2.1, 10.1)", () => {
    const names = ["10.1 X", "2.1 B", "1.2 A", "1.1 A", "1.10 Z"];
    expect(sortTopics(names.map((name) => ({ name }))).map((t) => t.name)).toEqual(["1.1 A", "1.2 A", "1.10 Z", "2.1 B", "10.1 X"]);
  });
  it("puts Paper 1 first, then Paper 2, each in order; unnumbered names go last", () => {
    const names = ["2 Molecules (Paper 2)", "10 Disease", "1 Cell structure (Paper 2)", "2 Molecules", "Extras"];
    expect(sortTopics(names.map((name) => ({ name }))).map((t) => t.name)).toEqual(["2 Molecules", "10 Disease", "Extras", "1 Cell structure (Paper 2)", "2 Molecules (Paper 2)"]);
  });
  it("knows the paper from the name", () => {
    expect(paperOf("3 Enzymes (Paper 2)")).toBe(2);
    expect(paperOf("3 Enzymes (paper 2) ")).toBe(2);
    expect(paperOf("3 Enzymes")).toBe(1);
    expect(paperOf("Paper 2 revision")).toBe(1);
    expect(paperOf("11 Biodiversity (Paper 4)")).toBe(4);
    expect(sortTopics(["11 B (Paper 4)", "1 A (Paper 2)", "3 C"].map((name) => ({ name }))).map((t) => t.name)).toEqual(["3 C", "1 A (Paper 2)", "11 B (Paper 4)"]);
  });
  it("reads the filter from the address", () => {
    expect([parsePaperFilter("1"), parsePaperFilter("2"), parsePaperFilter("4"), parsePaperFilter("3"), parsePaperFilter(undefined), parsePaperFilter("<script>")]).toEqual([1, 2, 4, null, null, null]);
    expect(compareTopics("1 A", "1 A")).toBe(0);
  });
});
