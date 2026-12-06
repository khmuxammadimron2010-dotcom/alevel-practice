// Books: the subject list for the filter box. The visibility SQL is the single `visibleBookWhere` in lib/books.ts.
// Student-reachable file: it only knows about books.
import { query } from "./db";
import { visibleBookWhere, type BookViewer } from "./books";

/** Subjects that have at least one book this viewer may see (one query). */
export async function listBookSubjects(viewer: BookViewer): Promise<{ id: number; name: string }[]> {
  const where = visibleBookWhere(viewer, 1);
  return query<{ id: number; name: string }>(
    `SELECT DISTINCT s.id, s.name FROM subjects s JOIN books b ON b.subject_id = s.id WHERE ${where.sql} ORDER BY s.name`,
    where.params,
  );
}
