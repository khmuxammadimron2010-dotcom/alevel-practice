// Ordering and "Paper 1 / Paper 2" grouping of a subject's topics for the student's subject page. Pure (no database).
// STUDENT CODE: never reads the marking scheme.

/** Paper 2 / Paper 4 topics are named "... (Paper 2)" / "... (Paper 4)" by the importers; everything else is Paper 1. */
export type Paper = 1 | 2 | 4;
export function paperOf(topicName: string): Paper {
  const m = /\(paper ([24])\)\s*$/i.exec(topicName);
  return m ? (Number(m[1]) as Paper) : 1;
}

/** The leading syllabus number of a topic name as numbers: "10 Infectious disease" -> [10], "1.1 Data representation" -> [1, 1]. */
function leadingNumbers(name: string): number[] {
  const m = /^\s*(\d+(?:\.\d+)*)/.exec(name);
  return m ? m[1].split(".").map(Number) : [];
}

/** Natural order: 1, 2, 3 ... 9, 10, 11 (not 1, 10, 11, 2), sub-topics after their chapter (1.1 before 1.2 before 2), then by name. */
export function compareTopics(a: string, b: string): number {
  const x = leadingNumbers(a);
  const y = leadingNumbers(b);
  if (x.length > 0 && y.length === 0) return -1;
  if (x.length === 0 && y.length > 0) return 1;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? -1) - (y[i] ?? -1);
    if (d !== 0) return d;
  }
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

/** Paper 1 first, then Paper 2, then Paper 4, each in natural order. */
export function sortTopics<T extends { name: string }>(topics: T[]): T[] {
  return [...topics].sort((a, b) => paperOf(a.name) - paperOf(b.name) || compareTopics(a.name, b.name));
}

/** The paper filter from the address: "1", "2", "4", or anything else = all papers. */
export function parsePaperFilter(value: string | undefined): Paper | null {
  return value === "1" ? 1 : value === "2" ? 2 : value === "4" ? 4 : null;
}
