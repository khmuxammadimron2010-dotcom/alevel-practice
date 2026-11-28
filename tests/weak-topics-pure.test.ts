// The "Topics to practise" ranking (lib/progress.ts weakestTopics). Pure maths, no database.
import { describe, expect, it } from "vitest";
import { weakestTopics, WEAK_TOPIC_LIMIT, type TopicScoreRow } from "@/lib/progress";

const row = (over: Partial<TopicScoreRow> = {}): TopicScoreRow => ({
  topicId: 1, subjectId: 10, subject: "Physics", topic: "Motion", level: "AS",
  totalMark: 5, maxTotal: 10, provisional: false, ...over,
});

describe("weakestTopics", () => {
  it("returns nothing when there are no finished tests (the empty state)", () => {
    expect(weakestTopics([])).toEqual([]);
  });

  it("works with a single finished test (minimum data = 1)", () => {
    const [w] = weakestTopics([row({ totalMark: 3, maxTotal: 4 })]);
    expect(w).toMatchObject({ topicId: 1, subjectId: 10, label: "Physics - Motion", percent: 75, tests: 1 });
  });

  it("averages the percentages of a topic's tests and ranks the lowest first", () => {
    const list = weakestTopics([
      row({ topicId: 1, topic: "Motion", totalMark: 10, maxTotal: 10 }),
      row({ topicId: 1, topic: "Motion", totalMark: 0, maxTotal: 10 }), // Motion: (100 + 0) / 2 = 50
      row({ topicId: 2, topic: "Forces", totalMark: 2, maxTotal: 10 }), // Forces: 20
      row({ topicId: 3, topic: "Waves", totalMark: 9, maxTotal: 10 }), // Waves: 90
    ]);
    expect(list.map((w) => [w.label, w.percent, w.tests])).toEqual([
      ["Physics - Forces", 20, 1],
      ["Physics - Motion", 50, 2],
      ["Physics - Waves", 90, 1],
    ]);
  });

  it("is a mean of test percentages, not total marks over total maximum", () => {
    // 1/1 = 100 % and 0/9 = 0 %: mean 50 (a pooled score would be 10 %)
    const [w] = weakestTopics([row({ totalMark: 1, maxTotal: 1 }), row({ totalMark: 0, maxTotal: 9 })]);
    expect(w.percent).toBe(50);
  });

  it("breaks ties A-Z so the order never jumps around", () => {
    const list = weakestTopics([
      row({ topicId: 3, topic: "Waves", totalMark: 5, maxTotal: 10 }),
      row({ topicId: 1, topic: "Atoms", totalMark: 5, maxTotal: 10 }),
      row({ topicId: 2, topic: "Heat", totalMark: 5, maxTotal: 10 }),
    ]);
    expect(list.map((w) => w.label)).toEqual(["Physics - Atoms", "Physics - Heat", "Physics - Waves"]);
  });

  it("shows at most 5 topics by default, and honours a smaller limit", () => {
    const many = Array.from({ length: 8 }, (_, i) => row({ topicId: 100 + i, topic: `T${i}`, totalMark: i, maxTotal: 10 }));
    const list = weakestTopics(many);
    expect(WEAK_TOPIC_LIMIT).toBe(5);
    expect(list).toHaveLength(5);
    expect(list.map((w) => w.percent)).toEqual([0, 10, 20, 30, 40]);
    expect(weakestTopics(many, 2)).toHaveLength(2);
    expect(weakestTopics(many, 0)).toEqual([]);
  });

  it("ignores tests without a usable maximum (no division by zero) and a topic with no usable test", () => {
    const list = weakestTopics([row({ topicId: 1, maxTotal: 0, totalMark: 0 }), row({ topicId: 2, topic: "Forces", totalMark: 1, maxTotal: 2 })]);
    expect(list.map((w) => w.topicId)).toEqual([2]);
  });

  it("flags a topic as provisional when any of its tests is provisional, but still counts it", () => {
    const [w] = weakestTopics([row({ provisional: false }), row({ provisional: true, totalMark: 10, maxTotal: 10 })]);
    expect(w.provisional).toBe(true);
    expect(w.tests).toBe(2);
    expect(weakestTopics([row()])[0].provisional).toBe(false);
  });

  it("asks Start for the single level the student used, otherwise for both levels", () => {
    expect(weakestTopics([row({ level: "AS" }), row({ level: "AS" })])[0].startLevel).toBe("AS");
    expect(weakestTopics([row({ level: "A2" })])[0].startLevel).toBe("A2");
    expect(weakestTopics([row({ level: "AS" }), row({ level: "A2" })])[0].startLevel).toBe("both");
    expect(weakestTopics([row({ level: null })])[0].startLevel).toBe("both");
    expect(weakestTopics([row({ level: "AS" }), row({ level: null })])[0].startLevel).toBe("both");
  });

  it("keeps the same topic name in two subjects apart (topics are told apart by id)", () => {
    const list = weakestTopics([
      row({ topicId: 1, subject: "Physics", topic: "Waves", totalMark: 1, maxTotal: 10 }),
      row({ topicId: 2, subject: "Maths", topic: "Waves", totalMark: 9, maxTotal: 10 }),
    ]);
    expect(list.map((w) => w.label)).toEqual(["Physics - Waves", "Maths - Waves"]);
  });
});
