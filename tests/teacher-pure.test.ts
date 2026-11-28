// Phase 5, the parts that need no database: the class/student numbers, sorting, the mark rule and
// the small display helpers. (The database parts are in teacher-db.test.ts.)
import { describe, expect, it } from "vitest";
import { buildClassProgress, parseStudentSort, sortStudents, type ClassAttemptRow, type ClassStudentRow, type StudentSummary } from "@/lib/class-progress";
import { formatAge, formatDate, formatDateTime } from "@/lib/format";
import { checkMarkText } from "@/lib/admin/review";

const day = (s: string) => new Date(`${s}Z`);
const student = (id: number, name: string, over: Partial<ClassStudentRow> = {}): ClassStudentRow => ({ id, name, lastActivity: null, needsReview: 0, ...over });
let nextId = 1;
const attempt = (userId: number, mark: number, max: number, doneAt: string, over: Partial<ClassAttemptRow> = {}): ClassAttemptRow => ({
  id: nextId++, userId, status: "done", doneAt: day(doneAt), totalMark: mark, maxTotal: max, provisional: false, ...over,
});

describe("class and student numbers", () => {
  const students = [student(1, "Amira"), student(2, "Bilal"), student(3, "Chen")];

  it("works out each student's average, latest score and the class average", () => {
    const result = buildClassProgress(students, [
      attempt(1, 8, 10, "2026-11-02T10:00:00"), // 80%
      attempt(1, 6, 10, "2026-11-03T10:00:00"), // 60% (Amira's latest)
      attempt(2, 9, 10, "2026-11-03T11:00:00"), // 90%
    ]);
    const [amira, bilal, chen] = result.students;
    expect(amira).toMatchObject({ testsFinished: 2, averagePercent: 70, latestPercent: 60 });
    expect(bilal).toMatchObject({ testsFinished: 1, averagePercent: 90, latestPercent: 90 });
    expect(chen).toMatchObject({ testsFinished: 0, averagePercent: null, latestPercent: null }); // no finished test: still listed
    expect(result.testsFinished).toBe(3);
    expect(result.averagePercent).toBe(77); // (80 + 60 + 90) / 3 = 76.67, every test counts once
  });

  it("ONLY attempts with status 'done' count", () => {
    const result = buildClassProgress(students, [
      attempt(1, 5, 10, "2026-11-02T10:00:00"),
      attempt(1, 10, 10, "2026-11-03T10:00:00", { status: "queued" }), // would lift the average to 75 if it counted
      attempt(1, 10, 10, "2026-11-03T10:00:00", { status: "marking" }),
      attempt(1, 10, 10, "2026-11-03T10:00:00", { status: "in_progress" }),
    ]);
    expect(result.students[0]).toMatchObject({ testsFinished: 1, averagePercent: 50, latestPercent: 50 });
    expect(result.testsFinished).toBe(1);
    expect(result.points).toHaveLength(1);
  });

  it("ignores attempts with no maximum and attempts of students who are not in this class", () => {
    const result = buildClassProgress(students, [attempt(1, 0, 0, "2026-11-02T10:00:00"), attempt(99, 10, 10, "2026-11-02T10:00:00"), attempt(2, 1, 2, "2026-11-02T10:00:00")]);
    expect(result.testsFinished).toBe(1);
    expect(result.averagePercent).toBe(50);
  });

  it("an empty class gives no average and no points", () => {
    const result = buildClassProgress([], []);
    expect(result).toMatchObject({ points: [], students: [], testsFinished: 0, averagePercent: null, provisional: false });
  });

  it("the class line has one dot per day: the average of that day's tests", () => {
    const result = buildClassProgress(students, [
      attempt(1, 8, 10, "2026-11-02T08:00:00"),
      attempt(2, 6, 10, "2026-11-02T23:30:00"), // same UTC day as the one above: (80 + 60) / 2 = 70
      attempt(1, 9, 10, "2026-11-04T10:00:00"),
    ]);
    expect(result.points.map((p) => [p.at.slice(0, 10), p.percent])).toEqual([["2026-11-02", 70], ["2026-11-04", 90]]);
    expect(result.points[0].label).toBe("Class average, 2 tests");
    expect(result.points[1].label).toBe("Class average, 1 test");
    expect(new Set(result.points.map((p) => p.id)).size).toBe(2); // unique ids (they are React keys)
  });

  it("marks provisional scores (a flagged answer) for the student, the day and the class", () => {
    const result = buildClassProgress(students, [
      attempt(1, 8, 10, "2026-11-02T10:00:00", { provisional: true }),
      attempt(2, 9, 10, "2026-11-03T10:00:00"),
    ]);
    expect(result.students.map((s) => s.provisional)).toEqual([true, false, false]);
    expect(result.points.map((p) => p.provisional)).toEqual([true, false]);
    expect(result.provisional).toBe(true);
  });

  it("uses the same rounding as the student's own chart (half rounds up)", () => {
    const result = buildClassProgress([student(1, "A")], [attempt(1, 1, 8, "2026-11-02T10:00:00"), attempt(1, 3, 8, "2026-11-03T10:00:00")]); // 12.5 -> 13, 37.5 -> 38
    expect(result.students[0].averagePercent).toBe(26); // (13 + 38) / 2 = 25.5 -> 26
  });
});

describe("sorting the student table", () => {
  const summary = (id: number, name: string, avg: number | null, activity: string | null): StudentSummary => ({
    id, name, testsFinished: avg === null ? 0 : 1, averagePercent: avg, latestPercent: avg, lastActivity: activity ? day(activity) : null, needsReview: 0, provisional: false,
  });
  const list = [summary(1, "bilal", 60, "2026-11-01T00:00:00"), summary(2, "Amira", null, null), summary(3, "Chen", 90, "2026-11-05T00:00:00"), summary(4, "dina", 75, null)];
  const names = (sorted: StudentSummary[]) => sorted.map((s) => s.name);

  it("by name, ignoring capital letters, either way", () => {
    expect(names(sortStudents(list, "name", "asc"))).toEqual(["Amira", "bilal", "Chen", "dina"]);
    expect(names(sortStudents(list, "name", "desc"))).toEqual(["dina", "Chen", "bilal", "Amira"]);
  });

  it("by average: students with no tests always go last", () => {
    expect(names(sortStudents(list, "average", "desc"))).toEqual(["Chen", "dina", "bilal", "Amira"]);
    expect(names(sortStudents(list, "average", "asc"))).toEqual(["bilal", "dina", "Chen", "Amira"]);
  });

  it("by last activity: students with no activity always go last", () => {
    expect(names(sortStudents(list, "activity", "desc"))).toEqual(["Chen", "bilal", "Amira", "dina"]);
    expect(names(sortStudents(list, "activity", "asc"))).toEqual(["bilal", "Chen", "Amira", "dina"]);
  });

  it("does not change the list it was given", () => {
    const before = names(list);
    sortStudents(list, "average", "desc");
    expect(names(list)).toEqual(before);
  });

  it("reads the address: unknown values fall back to name A-Z; scores and dates default to biggest first", () => {
    expect(parseStudentSort(undefined, undefined)).toEqual({ sort: "name", dir: "asc" });
    expect(parseStudentSort("nonsense", "sideways")).toEqual({ sort: "name", dir: "asc" });
    expect(parseStudentSort("average", undefined)).toEqual({ sort: "average", dir: "desc" });
    expect(parseStudentSort("activity", "asc")).toEqual({ sort: "activity", dir: "asc" });
  });
});

describe("the teacher's mark rule", () => {
  it("accepts whole numbers from 0 up to the question's maximum", () => {
    expect(checkMarkText("0", 3)).toEqual({ ok: true, mark: 0 });
    expect(checkMarkText("3", 3)).toEqual({ ok: true, mark: 3 });
    expect(checkMarkText(" 2 ", 3)).toEqual({ ok: true, mark: 2 }); // spaces around it are fine
    expect(checkMarkText("007", 9)).toEqual({ ok: true, mark: 7 });
  });

  it("refuses anything above the maximum", () => {
    const result = checkMarkText("4", 3);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("between 0 and 3");
  });

  it("refuses decimals, negatives, text, exponents, hex and nothing at all", () => {
    for (const bad of ["2.5", "3.0", "-1", "+1", "abc", "", "  ", "1e1", "0x2", "1,5", "١", "NaN", "Infinity", "12345"]) {
      expect(checkMarkText(bad, 99).ok, `"${bad}" should be refused`).toBe(false);
    }
  });
});

describe("display helpers", () => {
  it("formats dates in UTC", () => {
    const d = new Date("2026-11-28T14:05:59Z");
    expect(formatDate(d)).toBe("2026-11-28");
    expect(formatDateTime(d)).toBe("2026-11-28 14:05 UTC");
  });

  it("says how long ago something was", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const ago = (ms: number) => formatAge(new Date(now - ms), now);
    expect(ago(20_000)).toBe("less than a minute");
    expect(ago(5 * 60_000)).toBe("5 min");
    expect(ago(130 * 60_000)).toBe("2 h 10 min");
    expect(ago(3 * 24 * 3_600_000)).toBe("3 days");
    expect(formatAge(new Date(now + 60_000), now)).toBe("less than a minute"); // a clock a little ahead never shows a negative
  });
});
