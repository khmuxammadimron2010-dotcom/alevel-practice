// Phase 3 logic that needs no database: instant marking by code, and the progress numbers.
import { describe, expect, it } from "vitest";
import { markByCode, type CodeMarkInput } from "@/lib/marking/mark-by-code";
import { buildProgress, type ProgressRow } from "@/lib/progress";

describe("instant marking by code", () => {
  const mcq: CodeMarkInput = { type: "mcq", maxMarks: 2, answerText: "2", correctOption: 2, acceptedAnswers: null };
  const short: CodeMarkInput = { type: "short", maxMarks: 1, answerText: "", correctOption: null, acceptedAnswers: ["newton", "N"] };
  const long: CodeMarkInput = { type: "long", maxMarks: 4, answerText: "", correctOption: null, acceptedAnswers: null };

  it("mcq: full marks for the correct option, 0 for a wrong or empty one", () => {
    expect(markByCode(mcq)).toBe(2);
    expect(markByCode({ ...mcq, answerText: "0" })).toBe(0);
    expect(markByCode({ ...mcq, answerText: "" })).toBe(0);
    expect(markByCode({ ...mcq, answerText: "two" })).toBe(0);
  });

  it("mcq: option 0 is a real answer (not confused with 'no answer')", () => {
    expect(markByCode({ ...mcq, correctOption: 0, answerText: "0" })).toBe(2);
  });

  it("short: ignores capital letters and spaces around the answer", () => {
    expect(markByCode({ ...short, answerText: "newton" })).toBe(1);
    expect(markByCode({ ...short, answerText: "  NeWtOn \n" })).toBe(1);
    expect(markByCode({ ...short, answerText: "n" })).toBe(1); // another accepted answer
  });

  it("short: a different answer, a partly right answer or a blank answer gets 0", () => {
    expect(markByCode({ ...short, answerText: "newtons" })).toBe(0);
    expect(markByCode({ ...short, answerText: "joule" })).toBe(0);
    expect(markByCode({ ...short, answerText: "   " })).toBe(0);
  });

  it("long: a written answer waits for the AI (null); a blank one is 0 straight away", () => {
    expect(markByCode({ ...long, answerText: "Velocity is ..." })).toBeNull();
    expect(markByCode({ ...long, answerText: "  \n " })).toBe(0);
  });
});

describe("progress numbers", () => {
  const row = (id: number, day: string, mark: number, max: number, extra: Partial<ProgressRow> = {}): ProgressRow => ({
    id,
    doneAt: new Date(`2026-01-${day}T10:00:00Z`),
    totalMark: mark,
    maxTotal: max,
    subject: "Physics",
    topic: "Motion",
    level: "AS",
    provisional: false,
    ...extra,
  });

  it("gives score % per finished test, oldest first", () => {
    const { points } = buildProgress([row(2, "20", 3, 4), row(1, "10", 1, 4)]);
    expect(points.map((p) => [p.id, p.percent])).toEqual([[1, 25], [2, 75]]);
    expect(points[0].label).toBe("Physics - Motion (AS)");
  });

  it("averages per subject and per topic", () => {
    const { bySubject, byTopic } = buildProgress([
      row(1, "10", 1, 2), // 50
      row(2, "11", 2, 2), // 100
      row(3, "12", 1, 4, { subject: "Chemistry", topic: "Atoms" }), // 25
    ]);
    expect(bySubject).toEqual([
      { label: "Chemistry", percent: 25, count: 1 },
      { label: "Physics", percent: 75, count: 2 },
    ]);
    expect(byTopic.map((r) => r.label)).toEqual(["Chemistry - Atoms", "Physics - Motion"]);
  });

  it("marks provisional attempts and skips attempts with no maximum", () => {
    const { points } = buildProgress([row(1, "10", 1, 2, { provisional: true }), row(2, "11", 0, 0)]);
    expect(points).toHaveLength(1);
    expect(points[0].provisional).toBe(true);
  });

  it("is empty when there are no finished tests", () => {
    expect(buildProgress([])).toEqual({ points: [], bySubject: [], byTopic: [] });
  });
});
