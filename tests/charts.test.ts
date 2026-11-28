// The progress charts (components/ProgressChart.tsx, ClassChart.tsx) and their pure helpers (lib/progress.ts).
// The charts are rendered to a string on the server, exactly as the pages do; no browser, no database.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClassChart } from "@/components/ClassChart";
import { ProgressChart } from "@/components/ProgressChart";
import type { ChartPoint } from "@/lib/progress";
import { describeLine, formatChartDate, meanPercent, roundedTopBar, spansYears } from "@/lib/progress";
import type { StudentSummary } from "@/lib/class-progress";

const point = (id: number, at: string, percent: number, provisional = false): ChartPoint => ({ id, at, percent, label: `Physics - Motion ${id} (AS)`, provisional });
const points = [point(1, "2026-11-02T10:00:00.000Z", 60), point(2, "2026-11-09T10:00:00.000Z", 70, true), point(3, "2026-11-16T10:00:00.000Z", 80)];
const render = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe("chart helpers", () => {
  it("formats dates from the text itself (no time zone shift)", () => {
    expect(formatChartDate("2026-11-03T23:59:00.000Z")).toBe("3 Nov");
    expect(formatChartDate("2026-01-31T00:00:00.000Z", true)).toBe("31 Jan 2026");
    expect(formatChartDate("nonsense")).toBe("nonsense");
  });
  it("knows when the dates cross a year", () => {
    expect(spansYears([{ at: "2026-01-01" }, { at: "2026-12-31" }])).toBe(false);
    expect(spansYears([{ at: "2025-12-31" }, { at: "2026-01-01" }])).toBe(true);
  });
  it("averages like the rest of the app (rounded mean) and says null for nothing", () => {
    expect(meanPercent([{ percent: 60 }, { percent: 71 }])).toBe(66);
    expect(meanPercent([])).toBeNull();
  });
  it("summarises a line in one sentence", () => {
    expect(describeLine(points, 70)).toBe("3 finished tests. Average 70%, latest 80%, best 80%.");
    expect(describeLine([point(1, "2026-11-02", 55)], 55)).toBe("1 finished test. Score 55%.");
    expect(describeLine([], null)).toBe("No finished tests yet.");
  });
  it("draws a column with rounded top corners only, never taller than it is", () => {
    const path = roundedTopBar(10, 20, 30, 50, 6);
    expect(path.startsWith("M10 70 V26 Q10 20 16 20 H34 Q40 20 40 26 V70 Z")).toBe(true);
    // a very short column cannot have a radius bigger than itself
    expect(roundedTopBar(0, 98, 20, 2, 6)).toContain("V100");
  });
});

describe("ProgressChart output", () => {
  const html = render(createElement(ProgressChart, { points, averages: [{ title: "Average per subject", rows: [{ label: "Physics", percent: 70, count: 3 }] }] }));

  it("has an accessible summary", () => {
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Score per finished test. 3 finished tests. Average 70%, latest 80%, best 80%."');
  });
  it("draws the area, line, dots with tooltips, an average guide and the latest value", () => {
    expect(html).toContain("chart-area");
    expect(html).toContain("chart-line");
    expect(html).toContain("<title>16 Nov 2026: Physics - Motion 3 (AS) - 80%</title>");
    expect(html).toContain("(provisional)</title>");
    expect(html).toContain("chart-dot-provisional");
    expect(html).toContain("average 70%");
    expect(html).toContain("chart-halo"); // the latest dot's ring
  });
  it("labels the axis with short dates and percentages", () => {
    expect(html).toContain(">2 Nov<");
    expect(html).toContain(">16 Nov<");
    expect(html).toContain(">100%<");
  });
  it("gives the gradient its own id and takes its colour from classes, not from the markup", () => {
    expect(html).toContain('id="progress-line-fill"');
    expect(html).toContain('fill="url(#progress-line-fill)"');
    expect(html).not.toMatch(/style=|#[0-9a-f]{6}|rgb\(/i);
  });
  it("has a key, headline numbers and a table for screen readers", () => {
    expect(html).toContain("chart-legend");
    expect(html).toContain("Provisional: a teacher still has to confirm a mark");
    expect(html).toContain("chart-stats");
    expect(html).toContain("chart-sr-only");
  });
  it("draws the average bars with the name above each bar", () => {
    expect(html).toContain("Average scores: Physics 70%");
    expect(html).toContain("3 tests");
  });
  it("two charts on one page keep unique ids", () => {
    const other = render(createElement(ProgressChart, { points, idPrefix: "other" }));
    expect(other).toContain('id="other-line-fill"');
  });
  it("shows a friendly empty state with the given sentence", () => {
    const empty = render(createElement(ProgressChart, { points: [], emptyText: "Nothing yet, sorry." }));
    expect(empty).toContain("chart-empty");
    expect(empty).toContain("Nothing yet, sorry.");
    expect(empty).not.toContain('role="img"');
  });
  it("copes with a single test (no line, no area, no average guide)", () => {
    const one = render(createElement(ProgressChart, { points: [point(1, "2026-11-02T10:00:00.000Z", 100)] }));
    expect(one).not.toContain("chart-line");
    expect(one).not.toContain("chart-area");
    expect(one).not.toContain("chart-class-average");
    expect(one).toContain(">100%<");
  });
});

const student = (id: number, name: string, averagePercent: number | null, provisional = false): StudentSummary => ({
  id, name, testsFinished: averagePercent === null ? 0 : 2, averagePercent, latestPercent: averagePercent, lastActivity: null, needsReview: 0, provisional,
});

describe("ClassChart output", () => {
  const students = [student(1, "Amira", 80), student(2, "Bilal", 60, true), student(3, "Chen", null)];
  const html = render(createElement(ClassChart, { title: "Class progress", points, students, averagePercent: 70 }));

  it("labels the class average on both charts and summarises the columns", () => {
    expect(html).toContain("class average 70%");
    expect(html).toContain("Class average 70%");
    expect(html).toContain("Average score of each student (class average 70%): Amira 80%, Bilal 60%");
  });
  it("draws rounded columns (paths) with a tooltip each; students without a test are left out", () => {
    expect(html).toContain("<title>Amira: 80% average over 2 tests</title>");
    expect(html).toContain("(provisional)</title>");
    expect(html).toContain("chart-bar-provisional");
    expect(html).not.toContain("Chen");
    expect((html.match(/class="chart-bar chart-col/g) ?? []).length).toBe(2);
  });
  it("writes each score above its column and has keys for both charts", () => {
    expect(html).toContain("chart-value-small");
    expect((html.match(/class="chart-legend"/g) ?? []).length).toBe(2);
    expect(html).toContain("chart-key-column-hollow");
  });
  it("shows the empty state when no test is finished", () => {
    const empty = render(createElement(ClassChart, { title: "Class progress", points: [], students: [], averagePercent: null }));
    expect(empty).toContain("chart-empty");
    expect(empty).toContain("No finished tests in this class yet.");
  });
  it("says so when more students exist than columns are drawn", () => {
    const many = Array.from({ length: 45 }, (_, i) => student(i + 1, `Student ${i + 1}`, 50 + (i % 40)));
    const out = render(createElement(ClassChart, { title: "Class progress", points, students: many, averagePercent: 60 }));
    expect(out).toContain("Showing the first 40 of 45 students");
  });
});
