// The CSV download code (lib/admin/export-csv.ts): formula injection, quoting, the Excel BOM, the streamed response and
// the two row builders. Pure: no database, nothing real is touched.
import { describe, expect, it } from "vitest";
import { CLASS_RESULTS_HEADER, CSV_BOM, STUDENT_ATTEMPTS_HEADER, classResultsRows, csvCell, csvLine, csvResponse, csvText, safeFileName, studentAttemptRows } from "@/lib/admin/export-csv";
import type { StudentAttemptRow } from "@/lib/admin/student-detail";

describe("csvCell: formula injection", () => {
  it.each([
    ["=1+1", "'=1+1"],
    ["+44 7700 900123", "'+44 7700 900123"],
    ["-2+3", "'-2+3"],
    ["@SUM(A1:A9)", "'@SUM(A1:A9)"],
    ['=HYPERLINK("http://evil.example","click")', `"'=HYPERLINK(""http://evil.example"",""click"")"`],
    ["=cmd|' /C calc'!A0", "'=cmd|' /C calc'!A0"],
  ])("%j is made harmless", (input, expected) => {
    expect(csvCell(input)).toBe(expected);
  });

  it("a cell that starts with a TAB or a carriage return is prefixed (and quoted, as it holds a control character)", () => {
    expect(csvCell("\t=1+1")).toBe(`"'\t=1+1"`);
    expect(csvCell("\r=1+1")).toBe(`"'\r=1+1"`);
  });

  it("a dangerous character that is NOT first is left alone", () => {
    expect(csvCell("a=b")).toBe("a=b");
    expect(csvCell("Mary-Jane O'Neil")).toBe("Mary-Jane O'Neil");
    expect(csvCell("x@school.test")).toBe("x@school.test");
  });

  it("plain text, empty values and real numbers pass through", () => {
    expect(csvCell("Alice")).toBe("Alice");
    expect(csvCell("")).toBe("");
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(0)).toBe("0");
    expect(csvCell(85)).toBe("85");
    expect(csvCell(Number.NaN)).toBe("");
  });
});

describe("csvCell: quoting", () => {
  it("wraps cells with a comma, a quote or a line break and doubles the quotes", () => {
    expect(csvCell("Smith, John")).toBe('"Smith, John"');
    expect(csvCell('He said "hi"')).toBe('"He said ""hi"""');
    expect(csvCell("line one\nline two")).toBe('"line one\nline two"');
    expect(csvCell("a\r\nb")).toBe('"a\r\nb"');
  });

  it("a row is cells joined by commas and ends with CRLF", () => {
    expect(csvLine(["a", "b,c", 3, null])).toBe('a,"b,c",3,\r\n');
  });
});

describe("the file", () => {
  it("starts with a UTF-8 byte-order mark so Excel opens accents correctly, then the header", () => {
    const text = csvText(["Name", "Score"], [["Zoë Ångström", 90]]);
    expect(text.startsWith(CSV_BOM)).toBe(true);
    expect(text).toBe("﻿Name,Score\r\nZoë Ångström,90\r\n");
  });

  it("the streamed response has the BOM once, the right headers and every row, even for a big file (several chunks)", async () => {
    const rows = Array.from({ length: 1234 }, (_, i) => [`Student ${i}`, i]);
    const res = csvResponse("class-results.csv", ["Name", "N"], rows);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="class-results.csv"');
    expect(res.headers.get("Cache-Control")).toMatch(/no-store/);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");

    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    expect(text.split(CSV_BOM).length).toBe(2); // exactly one BOM
    const lines = text.slice(1).split("\r\n");
    expect(lines[0]).toBe("Name,N");
    expect(lines.length).toBe(1234 + 2); // header + rows + the empty piece after the last CRLF
    expect(lines[1234]).toBe("Student 1233,1233");
  });

  it("an empty list still gives a file with just the header", async () => {
    const res = csvResponse("x.csv", ["A", "B"], []);
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await res.arrayBuffer());
    expect(text).toBe("﻿A,B\r\n");
  });

  it("file names are plain ASCII whatever the class or student is called (no quotes, slashes or line breaks)", () => {
    expect(safeFileName("Year 12A", "results", "2026-11-28")).toBe("year-12a-results-2026-11-28.csv");
    expect(safeFileName('../../etc/passwd"\r\nX-Evil: 1', "results")).toBe("etc-passwd-x-evil-1-results.csv");
    expect(safeFileName("Zoë", "attempts")).toBe("zoe-attempts.csv");
    expect(safeFileName("日本語")).toBe("export.csv");
    for (const name of [safeFileName('a"b'), safeFileName("a\nb"), safeFileName("a/b\\c")]) expect(name).toMatch(/^[a-z0-9-]+\.csv$/);
  });
});

describe("the two row builders", () => {
  const summary = (over: Partial<Parameters<typeof classResultsRows>[0][number]> = {}) => ({
    id: 1, name: "Alice", email: "alice@x.test", testsFinished: 3, averagePercent: 72, latestPercent: 80,
    lastActivity: new Date("2026-11-02T10:00:00Z"), needsReview: 5, provisional: false, ...over,
  });

  it("class rows: name, email, tests finished, average, latest score, last activity, provisional (and nothing more)", () => {
    expect(CLASS_RESULTS_HEADER).toEqual(["Student name", "Email", "Tests finished", "Average %", "Latest score %", "Last activity", "Provisional"]);
    expect(classResultsRows([summary(), summary({ id: 2, name: "Bob", email: "b@x.test", testsFinished: 0, averagePercent: null, latestPercent: null, lastActivity: null, provisional: true })])).toEqual([
      ["Alice", "alice@x.test", 3, 72, 80, "2026-11-02", "no"],
      ["Bob", "b@x.test", 0, null, null, "", "yes"],
    ]);
  });

  it("a student called =HYPERLINK(...) or with a hostile email comes out as harmless text in the finished file", () => {
    const evil = summary({ name: '=HYPERLINK("http://evil.example","x")', email: "@evil.test" });
    const line = csvLine(classResultsRows([evil])[0]);
    expect(line.startsWith(`"'=HYPERLINK(""http://evil.example"",""x"")",'@evil.test,`)).toBe(true);
  });

  it("attempt rows: only finished tests have a score and percent; the level falls back to 'AS + A2'", () => {
    const base: StudentAttemptRow = { id: 1, status: "done", startedAt: new Date("2026-11-03T09:00:00Z"), subject: "Physics", topic: "Motion", level: "AS", totalMark: 7, maxTotal: 10, needsReview: 1 };
    const rows = studentAttemptRows({ name: "Alice", email: "alice@x.test" }, [
      base,
      { ...base, id: 2, status: "queued", totalMark: null, maxTotal: 12, level: null, topic: null, needsReview: 0 },
    ]);
    expect(STUDENT_ATTEMPTS_HEADER).toEqual(["Student name", "Email", "Started", "Subject", "Topic", "Level", "Status", "Score", "Out of", "Percent", "Answers needing review"]);
    expect(rows[0]).toEqual(["Alice", "alice@x.test", "2026-11-03", "Physics", "Motion", "AS", "Done", 7, 10, 70, 1]);
    expect(rows[1]).toEqual(["Alice", "alice@x.test", "2026-11-03", "Physics", null, "AS + A2", "Waiting to be marked", null, null, null, 0]);
  });

  it("a topic or subject typed as a formula is neutralised in the finished attempts file", () => {
    const row: StudentAttemptRow = { id: 1, status: "done", startedAt: new Date("2026-11-03T09:00:00Z"), subject: "=1+1", topic: "+SUM(A1)", level: "AS", totalMark: 1, maxTotal: 2, needsReview: 0 };
    const line = csvLine(studentAttemptRows({ name: "A", email: "a@x.test" }, [row])[0]);
    expect(line).toContain(",'=1+1,'+SUM(A1),");
  });
});
