// Books: what the reader page puts in its frame. The Google Drive file id is read here (server side) and turned into the
// fixed preview address; the page never shows the raw id or any link the teacher typed. Same visibility rules as lib/books.ts.
import { query } from "./db";
import { drivePreviewUrl, driveViewUrl, visibleBookWhere, type BookViewer } from "./books";

export type BookReaderSource = { kind: "upload" } | { kind: "drive"; previewUrl: string; viewUrl: string };

/** null = missing OR this viewer may not see it (same answer, so nobody can probe for hidden books). */
export async function getBookReaderSource(viewer: BookViewer, id: number): Promise<BookReaderSource | null> {
  const where = visibleBookWhere(viewer, 2);
  const rows = await query<{ source: "drive" | "upload"; drive_file_id: string | null }>(
    `SELECT b.source, b.drive_file_id FROM books b WHERE b.id = $1 AND ${where.sql}`,
    [id, ...where.params],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.source === "upload") return { kind: "upload" };
  if (!row.drive_file_id) return null;
  return { kind: "drive", previewUrl: drivePreviewUrl(row.drive_file_id), viewUrl: driveViewUrl(row.drive_file_id) };
}
