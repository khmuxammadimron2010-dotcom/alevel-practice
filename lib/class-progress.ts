// The numbers behind the teacher's class page: the class chart and the student table.
// Pure functions (no database, no marking scheme), so they are easy to test and can be reused.
//
// The rules, in one place:
//  - ONLY attempts with status 'done' count. Queued / being marked / in-progress tests never do.
//  - A score is a whole-number percentage (percentOf, the same rule as the student's own chart).
//  - A student's average = the average of their test percentages. The class average = the average
//    of all the class's test percentages (every finished test counts once).
//  - "Provisional" = some answer of the test is still flagged for review, so the score may change.
import { percentOf, type ChartPoint } from "./progress";

/** One attempt, as read from the database (any status: this file keeps only the 'done' ones). */
export type ClassAttemptRow = {
  id: number;
  userId: number;
  status: string;
  doneAt: Date;
  totalMark: number;
  maxTotal: number;
  provisional: boolean;
};

/** One student of the class, with the two numbers that do not come from finished tests. */
export type ClassStudentRow = {
  id: number;
  name: string;
  avatarVersion?: number | string | null; // picture version number only (never the picture)
  lastActivity: Date | null; // latest time they started, finished or had a test marked
  needsReview: number; // answers of theirs flagged for the teacher
};

export type StudentSummary = {
  id: number;
  name: string;
  avatarVersion?: number | string | null; // picture version number only
  testsFinished: number;
  averagePercent: number | null; // null = no finished test yet
  latestPercent: number | null;
  lastActivity: Date | null;
  needsReview: number;
  provisional: boolean; // some finished test of theirs is still provisional
};

export type ClassProgress = {
  points: ChartPoint[]; // class average per day (oldest first)
  students: StudentSummary[];
  testsFinished: number;
  averagePercent: number | null;
  provisional: boolean;
};

const average = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) / values.length);
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

export function buildClassProgress(students: ClassStudentRow[], attempts: ClassAttemptRow[]): ClassProgress {
  const inClass = new Set(students.map((s) => s.id));

  // Finished tests of this class's students that have a real maximum, oldest first.
  const usable = attempts
    .filter((a) => a.status === "done" && inClass.has(a.userId) && a.maxTotal > 0)
    .map((a) => ({ ...a, percent: percentOf(a.totalMark, a.maxTotal) }))
    .sort((a, b) => a.doneAt.getTime() - b.doneAt.getTime() || a.id - b.id);

  // One summary per student (students with no finished test still appear, with nulls).
  const byStudent = new Map<number, typeof usable>();
  for (const a of usable) byStudent.set(a.userId, [...(byStudent.get(a.userId) ?? []), a]);

  const summaries: StudentSummary[] = students.map((s) => {
    const mine = byStudent.get(s.id) ?? [];
    return {
      id: s.id,
      name: s.name,
      avatarVersion: s.avatarVersion ?? null,
      testsFinished: mine.length,
      averagePercent: mine.length > 0 ? average(mine.map((a) => a.percent)) : null,
      latestPercent: mine.length > 0 ? mine[mine.length - 1].percent : null,
      lastActivity: s.lastActivity,
      needsReview: s.needsReview,
      provisional: mine.some((a) => a.provisional),
    };
  });

  // The class line: one dot per day that had finished tests (the average of that day's tests).
  const days = new Map<string, typeof usable>();
  for (const a of usable) days.set(dayOf(a.doneAt), [...(days.get(dayOf(a.doneAt)) ?? []), a]);
  const points: ChartPoint[] = [...days.entries()].map(([day, list], i) => ({
    id: i + 1,
    at: `${day}T00:00:00.000Z`,
    percent: average(list.map((a) => a.percent)),
    label: `Class average, ${list.length} test${list.length === 1 ? "" : "s"}`,
    provisional: list.some((a) => a.provisional),
  }));

  return {
    points,
    students: summaries,
    testsFinished: usable.length,
    averagePercent: usable.length > 0 ? average(usable.map((a) => a.percent)) : null,
    provisional: usable.some((a) => a.provisional),
  };
}

// --- sorting the student table ---------------------------------------------------------------

export type StudentSort = "name" | "average" | "activity";
export type SortDirection = "asc" | "desc";

/** Read ?sort=&dir= from the address. Anything unknown falls back to name A-Z. */
export function parseStudentSort(sort: string | undefined, dir: string | undefined): { sort: StudentSort; dir: SortDirection } {
  const key: StudentSort = sort === "average" || sort === "activity" ? sort : "name";
  const defaultDir: SortDirection = key === "name" ? "asc" : "desc"; // best score / most recent first
  return { sort: key, dir: dir === "asc" || dir === "desc" ? dir : defaultDir };
}

/** A sorted copy. Students with no value (no tests / no activity) always go last, whichever way you sort. */
export function sortStudents(students: StudentSummary[], sort: StudentSort, dir: SortDirection): StudentSummary[] {
  const sign = dir === "asc" ? 1 : -1;
  const byName = (a: StudentSummary, b: StudentSummary) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id - b.id;
  const value = (s: StudentSummary): number | null =>
    sort === "average" ? s.averagePercent : sort === "activity" ? (s.lastActivity?.getTime() ?? null) : null;

  return [...students].sort((a, b) => {
    if (sort === "name") return sign * byName(a, b);
    const x = value(a);
    const y = value(b);
    if (x === null && y === null) return byName(a, b);
    if (x === null) return 1;
    if (y === null) return -1;
    return sign * (x - y) || byName(a, b);
  });
}
