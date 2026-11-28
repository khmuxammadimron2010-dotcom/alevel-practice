// Turns finished attempts into the numbers the progress chart draws.
// Pure functions (no database, no marking scheme): the student dashboard uses them now,
// and the phase 5 teacher pages will reuse them for any student.

/** One finished attempt, as read from the database. */
export type ProgressRow = {
  id: number;
  doneAt: Date;
  totalMark: number;
  maxTotal: number;
  subject: string;
  topic: string | null;
  level: string | null;
  provisional: boolean; // some answer is flagged needs_review, so the score may still change
};

/** One dot on the line chart. */
export type ChartPoint = {
  id: number;
  at: string; // ISO date-time
  percent: number; // 0-100
  label: string; // "Physics - Motion (AS)"
  provisional: boolean;
};

/** One bar in an "average per subject / topic" list. */
export type AverageRow = { label: string; percent: number; count: number };

export type Progress = { points: ChartPoint[]; bySubject: AverageRow[]; byTopic: AverageRow[] };

/** Score as a whole-number percentage. Every chart, average and table in the app uses this one rule. */
export const percentOf = (mark: number, max: number) => Math.round((100 * mark) / max);

/** Average of several percentages, grouped by a label. Sorted A-Z. */
function averages(items: { label: string; percent: number }[]): AverageRow[] {
  const groups = new Map<string, number[]>();
  for (const item of items) groups.set(item.label, [...(groups.get(item.label) ?? []), item.percent]);
  return [...groups.entries()]
    .map(([label, values]) => ({
      label,
      percent: Math.round(values.reduce((a, b) => a + b, 0) / values.length),
      count: values.length,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Only attempts with a real maximum can be turned into a percentage. */
export function buildProgress(rows: ProgressRow[]): Progress {
  const usable = rows.filter((r) => r.maxTotal > 0).sort((a, b) => a.doneAt.getTime() - b.doneAt.getTime());

  const points: ChartPoint[] = usable.map((r) => ({
    id: r.id,
    at: r.doneAt.toISOString(),
    percent: percentOf(r.totalMark, r.maxTotal),
    label: `${r.subject}${r.topic ? ` - ${r.topic}` : ""}${r.level ? ` (${r.level})` : ""}`,
    provisional: r.provisional,
  }));

  return {
    points,
    bySubject: averages(usable.map((r, i) => ({ label: r.subject, percent: points[i].percent }))),
    byTopic: averages(
      usable.map((r, i) => ({ label: `${r.subject}${r.topic ? ` - ${r.topic}` : ""}`, percent: points[i].percent })),
    ),
  };
}

// ---------- "Topics to practise": the student's weakest topics ----------

/** One finished test of one topic, as read from the database (the student's own data only). */
export type TopicScoreRow = {
  topicId: number;
  subjectId: number;
  subject: string;
  topic: string;
  level: string | null; // "AS" / "A2", or null = the test used both levels
  totalMark: number;
  maxTotal: number;
  provisional: boolean; // some answer of this test is still flagged for a teacher to check
};

/** One line of the "Topics to practise" list. */
export type WeakTopic = {
  topicId: number;
  subjectId: number;
  label: string; // "Physics - Motion"
  percent: number; // average of the topic's finished tests, whole number
  tests: number; // how many finished tests the average is made of
  provisional: boolean; // at least one of those tests is still provisional
  startLevel: "AS" | "A2" | "both"; // what the Start button should ask for
};

/** How many weak topics the dashboard shows. */
export const WEAK_TOPIC_LIMIT = 5;

/**
 * The student's weakest topics, lowest average first (ties: A-Z, so the order never jumps around).
 * Rules: every row is a finished test; tests without a real maximum are ignored; a topic needs at least one
 * usable test; the average is the mean of the tests' percentages (same `percentOf` rule as everywhere else).
 * The Start button repeats the level when every test of the topic used the SAME single level, otherwise "both".
 */
export function weakestTopics(rows: TopicScoreRow[], limit = WEAK_TOPIC_LIMIT): WeakTopic[] {
  const byTopic = new Map<number, { first: TopicScoreRow; percents: number[]; levels: Set<string | null>; provisional: boolean }>();
  for (const r of rows) {
    if (!(r.maxTotal > 0)) continue;
    const entry = byTopic.get(r.topicId) ?? { first: r, percents: [], levels: new Set(), provisional: false };
    entry.percents.push(percentOf(r.totalMark, r.maxTotal));
    entry.levels.add(r.level);
    entry.provisional = entry.provisional || r.provisional;
    byTopic.set(r.topicId, entry);
  }

  const list: WeakTopic[] = [...byTopic.values()].map((e) => {
    const only = e.levels.size === 1 ? [...e.levels][0] : null;
    return {
      topicId: e.first.topicId,
      subjectId: e.first.subjectId,
      label: `${e.first.subject} - ${e.first.topic}`,
      percent: Math.round(e.percents.reduce((a, b) => a + b, 0) / e.percents.length),
      tests: e.percents.length,
      provisional: e.provisional,
      startLevel: only === "AS" || only === "A2" ? only : "both",
    };
  });
  list.sort((a, b) => a.percent - b.percent || a.label.localeCompare(b.label));
  return list.slice(0, Math.max(0, limit));
}

// ---------------------------------------------------------------------------------------------
// Presentation helpers for the SVG charts (components/ProgressChart.tsx and ClassChart.tsx).
// Pure text / number helpers: they change NOTHING about which tests are counted.
// ---------------------------------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-03T10:00:00Z" -> "3 Nov" (or "3 Nov 2026" with `withYear`). Reads the date part as written, so no time zone can shift it. */
export function formatChartDate(iso: string, withYear = false): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d || m < 1 || m > 12) return iso.slice(0, 10);
  return `${d} ${MONTHS[m - 1]}${withYear ? ` ${y}` : ""}`;
}

/** True when the dates of these points are not all in the same calendar year (then the axis labels show the year). */
export function spansYears(points: { at: string }[]): boolean {
  return new Set(points.map((p) => p.at.slice(0, 4))).size > 1;
}

/** Plain average of the dots' percentages, rounded like every other average in the app; null when there are none. */
export function meanPercent(points: { percent: number }[]): number | null {
  if (points.length === 0) return null;
  return Math.round(points.reduce((sum, p) => sum + p.percent, 0) / points.length);
}

/** One sentence for the chart's aria-label, e.g. "6 finished tests. Average 72%, latest 80%, best 90%." */
export function describeLine(points: { percent: number }[], average: number | null, noun = "finished test"): string {
  if (points.length === 0) return `No ${noun}s yet.`;
  const best = Math.max(...points.map((p) => p.percent));
  const latest = points[points.length - 1].percent;
  const count = `${points.length} ${noun}${points.length === 1 ? "" : "s"}`;
  return average === null || points.length === 1
    ? `${count}. Score ${latest}%.`
    : `${count}. Average ${average}%, latest ${latest}%, best ${best}%.`;
}

const trim = (n: number) => String(Math.round(n * 100) / 100);

/** SVG path of a column whose TOP corners are rounded (the bottom sits flat on the axis). */
export function roundedTopBar(x: number, top: number, width: number, height: number, radius: number): string {
  const r = Math.max(0, Math.min(radius, width / 2, height));
  const bottom = top + height;
  return [
    `M${trim(x)} ${trim(bottom)}`,
    `V${trim(top + r)}`,
    `Q${trim(x)} ${trim(top)} ${trim(x + r)} ${trim(top)}`,
    `H${trim(x + width - r)}`,
    `Q${trim(x + width)} ${trim(top)} ${trim(x + width)} ${trim(top + r)}`,
    `V${trim(bottom)}`,
    "Z",
  ].join(" ");
}
