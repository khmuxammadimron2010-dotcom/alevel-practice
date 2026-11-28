// CSV downloads for the teacher (a class's results, one student's attempts).
// Pure code: no database, no marking scheme. The pages' own queries supply the rows; this file only turns rows into
// a safe CSV file.
//
// SAFETY RULES (all in csvCell, so no column can forget them):
//  1. FORMULA INJECTION: a text cell that starts with = + - @ (or a tab / carriage return) would be run as a formula when
//     Excel / Sheets opens the file (a student could register with the name  =HYPERLINK("http://evil",...)). Such a cell
//     gets a single quote in front, which makes the spreadsheet show it as plain text.
//  2. QUOTING: a cell with a comma, a double quote, a tab or a line break is wrapped in double quotes, and any double
//     quote inside is doubled ("").
//  3. EXCEL + UTF-8: the file starts with a byte-order mark, so Excel reads accents and non-Latin names correctly.
//  4. Real numbers (JavaScript numbers) are written as plain digits and are never prefixed: we only ever produce
//     non-negative whole numbers ourselves, so a number can never be a formula.
import { percentOf } from "../progress";
import type { StudentSummary } from "../class-progress";
import type { StudentAttemptRow } from "./student-detail";

export const CSV_BOM = "﻿";
const FORMULA_START = /^[=+\-@\t\r]/;

export type CsvValue = string | number | null | undefined;

/** One cell, safe to put in a CSV file (see the rules above). */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";

  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** One line of the file (rows end with CRLF, the CSV standard). */
export function csvLine(cells: CsvValue[]): string {
  return `${cells.map(csvCell).join(",")}\r\n`;
}

/** The whole file as text: BOM, header, rows. (Handy for tests; downloads use csvResponse, which streams.) */
export function csvText(header: string[], rows: CsvValue[][]): string {
  return CSV_BOM + csvLine(header) + rows.map(csvLine).join("");
}

const ROWS_PER_CHUNK = 200;

/** A download response. The body is streamed in chunks, so a big file is never built as one huge string. */
export function csvResponse(fileName: string, header: string[], rows: CsvValue[][]): Response {
  const encoder = new TextEncoder();
  let next = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next === 0) controller.enqueue(encoder.encode(CSV_BOM + csvLine(header)));
      const chunk = rows.slice(next, next + ROWS_PER_CHUNK);
      next += ROWS_PER_CHUNK;
      if (chunk.length > 0) controller.enqueue(encoder.encode(chunk.map(csvLine).join("")));
      if (next >= rows.length) controller.close();
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "private, no-store", // student data: never kept by a shared cache
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** A file name that is plain ASCII (letters, digits, dashes): class and student names may hold anything. */
export function safeFileName(...parts: string[]): string {
  const slug = parts
    .join(" ")
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 60);
  return `${slug || "export"}.csv`;
}

const isoDate = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");

// --- the class results file ---------------------------------------------------------------------------------

export const CLASS_RESULTS_HEADER = ["Student name", "Email", "Tests finished", "Average %", "Latest score %", "Last activity", "Provisional"];

export type ClassExportStudent = StudentSummary & { email: string };

/** One row per student: the same numbers as the class page (only finished tests count). */
export function classResultsRows(students: ClassExportStudent[]): CsvValue[][] {
  return students.map((s) => [
    s.name,
    s.email,
    s.testsFinished,
    s.averagePercent, // empty when the student has no finished test
    s.latestPercent,
    isoDate(s.lastActivity),
    s.provisional ? "yes" : "no", // "yes" = some mark is still waiting for a teacher's check
  ]);
}

// --- one student's attempts file ----------------------------------------------------------------------------

export const STUDENT_ATTEMPTS_HEADER = ["Student name", "Email", "Started", "Subject", "Topic", "Level", "Status", "Score", "Out of", "Percent", "Answers needing review"];

const STATUS_TEXT = { in_progress: "In progress", queued: "Waiting to be marked", marking: "Being marked", done: "Done" } as const;

/** One row per attempt, newest first (the order the page uses). Only what the student page already shows the teacher. */
export function studentAttemptRows(student: { name: string; email: string }, attempts: StudentAttemptRow[]): CsvValue[][] {
  return attempts.map((a) => {
    const finished = a.status === "done" && a.totalMark !== null && a.maxTotal !== null && a.maxTotal > 0;
    return [
      student.name,
      student.email,
      isoDate(a.startedAt),
      a.subject,
      a.topic,
      a.level ?? "AS + A2",
      STATUS_TEXT[a.status],
      finished ? a.totalMark : null,
      finished ? a.maxTotal : null,
      finished ? percentOf(a.totalMark as number, a.maxTotal as number) : null,
      a.needsReview,
    ];
  });
}
