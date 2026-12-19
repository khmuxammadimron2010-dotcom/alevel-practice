// Books (PDFs and Google Drive links): visibility, queries, saving, audit. SERVER ONLY.
//
// WHO SEES WHAT (decided here, in SQL, on EVERY request; a book you may not see behaves exactly like a missing one):
//  - admin (Hakimov): every book.
//  - approved teacher: every book that is not hidden (whatever its visibility) PLUS all their own books, even hidden ones.
//  - student: not hidden AND (visibility 'students' OR (visibility 'classes' AND the student's class is one of the book's
//    classes)). Visibility 'teachers' is never shown to a student.
// WHO MAY CHANGE WHAT: the admin any book, a teacher only the books they created (canEditBook, re-checked INSIDE the
// save transaction). created_by is written once, on insert, and never changed by an edit.
// Students only ever receive BookCard fields: no storage key, no creator, no visibility, no class list.
import sharp from "sharp";
import type { PoolClient } from "pg";
import { query, withTransaction } from "./db";
import { containsPattern } from "./admin/sql";
import { isUniqueViolation } from "./pg-errors";
import { detectImageType, SITE_IMAGE_MAX_PIXELS } from "./site-images";
import { deleteObject, KEY_PATTERN, statObject } from "./storage";
import { BOOK_COVER_MAX_BYTES, BOOK_DESCRIPTION_MAX, BOOK_MAX_BYTES, BOOK_TITLE_MAX } from "./books-constants";

export { BOOK_COVER_MAX_BYTES, BOOK_DESCRIPTION_MAX, BOOK_MAX_BYTES, BOOK_TITLE_MAX } from "./books-constants";
export { formatFileSize } from "./books-format";

export type BookLevel = "AS" | "A2" | "both" | null;
export type BookVisibility = "students" | "classes" | "teachers";
export interface BookRow {
  id: number; title: string; subjectId: number | null; subjectName: string | null; level: BookLevel; description: string;
  source: "drive" | "upload"; driveFileId: string | null; fileSize: number | null; hasCover: boolean; allowDownload: boolean;
  hidden: boolean; visibility: BookVisibility; classIds: number[]; sortOrder: number; createdBy: number | null; createdByName: string | null; createdAt: string;
}
export interface BookViewer { id: number; role: "student" | "teacher" | "admin"; classId?: number | null }
/** Student-safe view: NO storage_key, NO created_by, NO class list, NO visibility. */
export interface BookCard { id: number; title: string; subjectName: string | null; level: BookLevel; description: string; source: "drive" | "upload"; fileSize: number | null; hasCover: boolean; allowDownload: boolean }

/** The input of saveBook (every field is validated again on the server; unknown fields are ignored). */
export interface BookInput {
  title?: unknown; subjectId?: unknown; level?: unknown; description?: unknown;
  source?: unknown;                 // "drive" | "upload"
  driveUrl?: unknown;               // a Drive link or a bare file id (source "drive")
  storageKey?: unknown;             // the key returned by POST /admin/books/upload (source "upload"; omit on edit to keep the file)
  originalName?: unknown;           // display name of the uploaded file
  visibility?: unknown; classIds?: unknown; allowDownload?: unknown; hidden?: unknown;
}

let uploadMaxBytes = BOOK_MAX_BYTES;
/** The upload size limit (200 MB). */
export function getUploadMaxBytes(): number {
  return uploadMaxBytes;
}
/** Tests only: lower the limit so the streaming check can be tested without a 200 MB body. */
export function __setUploadLimitForTests(bytes: number | null): void {
  if (process.env.NODE_ENV === "test") uploadMaxBytes = bytes ?? BOOK_MAX_BYTES;
}

export class BookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BookError";
  }
}

export function canEditBook(viewer: BookViewer, book: { createdBy: number | null }): boolean {
  if (viewer.role === "admin") return true;
  return viewer.role === "teacher" && book.createdBy !== null && book.createdBy === viewer.id;
}

// ---------------------------------------------------------------------------------------------------- Drive links

const DRIVE_ID = /^[A-Za-z0-9_-]{10,100}$/;
const DRIVE_HOSTS = new Set(["drive.google.com", "docs.google.com"]);
const DRIVE_PATH = /^\/(?:file|document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{10,100})(?:\/|$)/;

/** The Drive file id from a Drive link (or a bare id). Anything else (other hosts, javascript:, data:, long ids) -> null. */
export function parseDriveFileId(input: string): string | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (text.length === 0 || text.length > 2000) return null;
  if (DRIVE_ID.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || !DRIVE_HOSTS.has(url.hostname.toLowerCase())) return null;
  const fromPath = DRIVE_PATH.exec(url.pathname)?.[1];
  if (fromPath) return fromPath;
  if (url.hostname.toLowerCase() === "drive.google.com" && (url.pathname === "/open" || url.pathname === "/uc")) {
    const id = url.searchParams.get("id");
    if (id && DRIVE_ID.test(id)) return id;
  }
  return null;
}

export function drivePreviewUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview`;
}
export function driveViewUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;
}

// ---------------------------------------------------------------------------------------------------- visibility

/**
 * THE one place that says "this viewer may READ this book" (SQL condition on table alias `b`). Every student-reachable
 * query (lists, file / cover routes, reader page, subject filter) uses it. `first` = number of the first $ parameter.
 */
export function visibleBookWhere(viewer: BookViewer, first: number): { sql: string; params: unknown[] } {
  if (viewer.role === "admin") return { sql: "TRUE", params: [] };
  if (viewer.role === "teacher") {
    return { sql: `(b.hidden = false OR b.created_by = $${first})`, params: [viewer.id] };
  }
  // A student without a class (should not exist) only matches class -1, i.e. no class-limited book.
  return {
    sql: `(b.hidden = false AND (b.visibility = 'students' OR (b.visibility = 'classes' AND EXISTS (
            SELECT 1 FROM book_classes bc WHERE bc.book_id = b.id AND bc.class_id = $${first}))))`,
    params: [viewer.classId ?? -1],
  };
}

/** Same rule, appending its parameters to `params`. */
function readableSql(viewer: BookViewer, params: unknown[]): string {
  const where = visibleBookWhere(viewer, params.length + 1);
  params.push(...where.params);
  return where.sql;
}

/** SQL for the search box and the subject filter. */
function filterSql(filter: { q?: string; subjectId?: number | null }, params: unknown[]): string {
  const parts: string[] = [];
  const q = typeof filter.q === "string" ? filter.q.trim().slice(0, 100) : "";
  if (q) {
    params.push(containsPattern(q));
    parts.push(`(b.title ILIKE $${params.length} OR b.description ILIKE $${params.length} OR s.name ILIKE $${params.length})`);
  }
  if (typeof filter.subjectId === "number" && Number.isInteger(filter.subjectId) && filter.subjectId > 0) {
    params.push(filter.subjectId);
    parts.push(`b.subject_id = $${params.length}`);
  }
  return parts.length ? ` AND ${parts.join(" AND ")}` : "";
}

const ORDER = "ORDER BY s.name ASC NULLS LAST, b.sort_order ASC, b.title ASC, b.id ASC";
const COVER = "EXISTS (SELECT 1 FROM book_covers c WHERE c.book_id = b.id)";

function toCard(r: Record<string, unknown>): BookCard {
  return {
    id: r.id as number,
    title: r.title as string,
    subjectName: (r.subject_name as string | null) ?? null,
    level: (r.level as BookLevel) ?? null,
    description: r.description as string,
    source: r.source as "drive" | "upload",
    fileSize: r.file_size == null ? null : Number(r.file_size),
    hasCover: Boolean(r.has_cover),
    allowDownload: Boolean(r.allow_download),
  };
}

export async function listBooksFor(viewer: BookViewer, filter: { q?: string; subjectId?: number | null } = {}): Promise<BookCard[]> {
  const params: unknown[] = [];
  const where = readableSql(viewer, params);
  const extra = filterSql(filter, params);
  const rows = await query(
    `SELECT b.id, b.title, s.name AS subject_name, b.level, b.description, b.source, b.file_size, ${COVER} AS has_cover, b.allow_download
       FROM books b LEFT JOIN subjects s ON s.id = b.subject_id
      WHERE ${where}${extra} ${ORDER}`,
    params,
  );
  return rows.map(toCard);
}

export async function getBookFor(viewer: BookViewer, id: number): Promise<BookCard | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const params: unknown[] = [id];
  const where = readableSql(viewer, params);
  const rows = await query(
    `SELECT b.id, b.title, s.name AS subject_name, b.level, b.description, b.source, b.file_size, ${COVER} AS has_cover, b.allow_download
       FROM books b LEFT JOIN subjects s ON s.id = b.subject_id
      WHERE b.id = $1 AND ${where}`,
    params,
  );
  return rows[0] ? toCard(rows[0]) : null;
}

/** What the file route needs. Includes the storage key, so it is for route handlers ONLY (never pass it to a page). */
export interface BookFileInfo { id: number; source: "drive" | "upload"; storageKey: string | null; fileSize: number | null; title: string; originalName: string | null; allowDownload: boolean }

export async function getBookFileFor(viewer: BookViewer, id: number): Promise<BookFileInfo | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const params: unknown[] = [id];
  const where = readableSql(viewer, params);
  const rows = await query(
    `SELECT b.id, b.source, b.storage_key, b.file_size, b.title, b.original_name, b.allow_download
       FROM books b WHERE b.id = $1 AND ${where}`,
    params,
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id as number, source: r.source as "drive" | "upload", storageKey: (r.storage_key as string | null) ?? null,
    fileSize: r.file_size == null ? null : Number(r.file_size), title: r.title as string,
    originalName: (r.original_name as string | null) ?? null, allowDownload: Boolean(r.allow_download),
  };
}

/** The cover picture (WebP) of a book the viewer may read, or null. */
export async function getBookCoverFor(viewer: BookViewer, id: number): Promise<Buffer | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const params: unknown[] = [id];
  const where = readableSql(viewer, params);
  const rows = await query(
    `SELECT c.data FROM books b JOIN book_covers c ON c.book_id = b.id WHERE b.id = $1 AND ${where}`,
    params,
  );
  return rows[0] ? Buffer.from(rows[0].data as Uint8Array) : null;
}

export async function listBooksAdmin(
  viewer: BookViewer & { role: "teacher" | "admin" },
  filter: { q?: string; subjectId?: number | null; id?: number } = {}, // id: just that one book (the edit page)
): Promise<BookRow[]> {
  if (viewer.role !== "teacher" && viewer.role !== "admin") return [];
  const params: unknown[] = [];
  const where = readableSql(viewer, params);
  let extra = filterSql(filter, params);
  if (filter.id !== undefined) {
    params.push(filter.id);
    extra += ` AND b.id = $${params.length}`;
  }
  const rows = await query(
    `SELECT b.id, b.title, b.subject_id, s.name AS subject_name, b.level, b.description, b.source, b.drive_file_id, b.file_size,
            ${COVER} AS has_cover, b.allow_download, b.hidden, b.visibility, b.sort_order, b.created_by, CASE WHEN u.role = 'admin' THEN 'School' ELSE u.name END AS created_by_name, b.created_at,
            COALESCE((SELECT array_agg(bc.class_id ORDER BY bc.class_id) FROM book_classes bc WHERE bc.book_id = b.id), '{}') AS class_ids
       FROM books b
       LEFT JOIN subjects s ON s.id = b.subject_id
       LEFT JOIN users u ON u.id = b.created_by
      WHERE ${where}${extra} ${ORDER}`,
    params,
  );
  return rows.map((r) => ({
    ...toCard(r),
    subjectId: (r.subject_id as number | null) ?? null,
    driveFileId: (r.drive_file_id as string | null) ?? null,
    hidden: Boolean(r.hidden),
    visibility: r.visibility as BookVisibility,
    classIds: ((r.class_ids as number[]) ?? []).map(Number),
    sortOrder: r.sort_order as number,
    createdBy: (r.created_by as number | null) ?? null,
    createdByName: (r.created_by_name as string | null) ?? null,
    createdAt: new Date(r.created_at as string | Date).toISOString(),
  }));
}

// ------------------------------------------------------------------------------------------------------ saving

/** Remove control, invisible and bidi characters, collapse whitespace. */
function cleanLine(value: unknown, max: number): string {
  const text = typeof value === "string" ? value : "";
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
/** Like cleanLine but keeps line breaks (for the description). */
function cleanText(value: unknown, max: number): string {
  const text = typeof value === "string" ? value : "";
  return text.replace(/\r\n?/g, "\n").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => (c === "\n" ? "\n" : " ")).trim().slice(0, max);
}
/** The display name of an uploaded file: ASCII basename only. */
export function safeOriginalName(value: unknown): string {
  const text = typeof value === "string" ? value : "";
  const base = text.split(/[\\/]/).pop() ?? "";
  const ascii = base.replace(/[^\x20-\x7e]/g, "").replace(/["<>:|?*\\]/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
  return ascii && ascii !== "." && ascii !== ".." ? ascii : "book.pdf";
}
function positiveInt(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,9}$/.test(value.trim()) ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}
function truthy(value: unknown): boolean {
  return value === true || value === "true" || value === "on" || value === "1" || value === 1;
}

function assertStaff(actor: BookViewer): void {
  if (actor.role !== "admin" && actor.role !== "teacher") throw new BookError("Only teachers can change books.");
}

async function audit(client: PoolClient, actor: BookViewer, bookId: number | null, action: string, summary: Record<string, unknown>): Promise<void> {
  await client.query("INSERT INTO books_audit (book_id, changed_by, action, summary) VALUES ($1, $2, $3, $4::jsonb)", [bookId, actor.id, action, JSON.stringify(summary)]);
}

/** Lock a book row and check that the actor may change it. */
async function lockForEdit(client: PoolClient, actor: BookViewer, id: number) {
  assertStaff(actor);
  const found = await client.query("SELECT * FROM books WHERE id = $1 FOR UPDATE", [id]);
  const row = found.rows[0];
  if (!row) throw new BookError("That book was not found.");
  if (!canEditBook(actor, { createdBy: row.created_by })) throw new BookError("You can only edit your own books.");
  return row as Record<string, unknown>;
}

export async function saveBook(actor: BookViewer, input: unknown, id?: number): Promise<{ id: number }> {
  assertStaff(actor);
  const data = (input && typeof input === "object" ? input : {}) as BookInput;

  const title = cleanLine(data.title, BOOK_TITLE_MAX);
  if (!title) throw new BookError("Please type a title.");
  const description = cleanText(data.description, BOOK_DESCRIPTION_MAX);
  const level = data.level === "AS" || data.level === "A2" || data.level === "both" ? data.level : null;
  const visibility = data.visibility === "classes" || data.visibility === "teachers" ? data.visibility : "students";
  const source = data.source === "drive" ? "drive" : data.source === "upload" ? "upload" : null;
  if (!source) throw new BookError("Please choose where the book comes from (Google Drive or upload).");
  const subjectId = data.subjectId === null || data.subjectId === undefined || data.subjectId === "" ? null : positiveInt(data.subjectId);
  if (data.subjectId !== null && data.subjectId !== undefined && data.subjectId !== "" && subjectId === null) throw new BookError("That subject does not exist.");

  // Source: a Drive file id (never the raw address) or an uploaded file's key.
  let driveFileId: string | null = null;
  let storageKey: string | null = null;
  if (source === "drive") {
    driveFileId = parseDriveFileId(typeof data.driveUrl === "string" ? data.driveUrl : "");
    if (!driveFileId) throw new BookError("That is not a Google Drive file link. Paste the link from Drive's Share button.");
  } else if (data.storageKey !== undefined && data.storageKey !== null && data.storageKey !== "") {
    if (typeof data.storageKey !== "string" || !KEY_PATTERN.test(data.storageKey)) throw new BookError("The uploaded file is not valid. Please upload it again.");
    storageKey = data.storageKey;
  }
  let newFileSize: number | null = null;
  if (storageKey) {
    const stat = await statObject(storageKey).catch(() => null);
    if (!stat || stat.size <= 0) throw new BookError("The uploaded file was not found. Please upload it again.");
    newFileSize = stat.size;
  }

  const classIds = visibility === "classes"
    ? [...new Set((Array.isArray(data.classIds) ? data.classIds : []).map(positiveInt).filter((n): n is number => n !== null))]
    : [];
  if (visibility === "classes" && classIds.length === 0) throw new BookError("Please choose at least one class.");
  const allowDownload = truthy(data.allowDownload);

  let oldKeyToDelete: string | null = null;
  const saved = await withTransaction(async (client) => {
    if (subjectId !== null && (await client.query("SELECT 1 FROM subjects WHERE id = $1", [subjectId])).rows.length === 0) throw new BookError("That subject does not exist.");
    if (classIds.length > 0) {
      const found = await client.query("SELECT count(*)::int AS n FROM classes WHERE id = ANY($1::int[])", [classIds]);
      if (found.rows[0].n !== classIds.length) throw new BookError("One of the chosen classes does not exist.");
    }
    if (storageKey) {
      const taken = await client.query("SELECT id FROM books WHERE storage_key = $1 AND id IS DISTINCT FROM $2", [storageKey, id ?? null]);
      if (taken.rows.length > 0) throw new BookError("That uploaded file is already used by another book.");
    }

    let bookId: number;
    let action: "add" | "edit" | "upload" = "add";
    let summary: Record<string, unknown>;
    try {
      if (id === undefined) {
        if (source === "upload" && !storageKey) throw new BookError("Please upload the PDF file.");
        const hidden = truthy(data.hidden);
        const next = await client.query("SELECT COALESCE(max(sort_order), 0) + 1 AS n FROM books WHERE subject_id IS NOT DISTINCT FROM $1", [subjectId]);
        const inserted = await client.query(
          `INSERT INTO books (title, subject_id, level, description, source, drive_file_id, storage_key, file_size, original_name,
                              visibility, allow_download, hidden, sort_order, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
          [title, subjectId, level, description, source, driveFileId, storageKey, newFileSize,
           storageKey ? safeOriginalName(data.originalName) : null, visibility, allowDownload, hidden, next.rows[0].n, actor.id],
        );
        bookId = inserted.rows[0].id;
        summary = { title, source, subjectId, level, visibility, classIds, allowDownload, hidden };
      } else {
        const old = await lockForEdit(client, actor, id);
        bookId = id;
        action = "edit";
        let keyAfter = old.storage_key as string | null;
        let sizeAfter = old.file_size == null ? null : Number(old.file_size);
        let nameAfter = old.original_name as string | null;
        let driveAfter = old.drive_file_id as string | null;
        const changed: Record<string, unknown> = {};
        if (source === "drive") {
          if (old.storage_key) oldKeyToDelete = old.storage_key as string;
          keyAfter = null; sizeAfter = null; nameAfter = null; driveAfter = driveFileId;
          if (old.drive_file_id !== driveFileId) changed.driveFileId = driveFileId;
          if (old.source !== "drive") changed.source = "drive";
        } else {
          if (storageKey && storageKey !== old.storage_key) {
            if (old.storage_key) oldKeyToDelete = old.storage_key as string;
            keyAfter = storageKey; sizeAfter = newFileSize; nameAfter = safeOriginalName(data.originalName); driveAfter = null;
            changed.file = "replaced";
            action = "upload";
          } else if (!old.storage_key) {
            throw new BookError("Please upload the PDF file.");
          }
        }
        const hidden = data.hidden === undefined ? Boolean(old.hidden) : truthy(data.hidden);
        let sortOrder = old.sort_order as number;
        if ((old.subject_id ?? null) !== subjectId) {
          const next = await client.query("SELECT COALESCE(max(sort_order), 0) + 1 AS n FROM books WHERE subject_id IS NOT DISTINCT FROM $1", [subjectId]);
          sortOrder = next.rows[0].n;
        }
        const oldClasses = (await client.query("SELECT class_id FROM book_classes WHERE book_id = $1 ORDER BY class_id", [id])).rows.map((r) => r.class_id as number);
        const after: Record<string, unknown> = { title, subjectId, level, description, visibility, allowDownload, hidden };
        const before: Record<string, unknown> = {
          title: old.title, subjectId: old.subject_id, level: old.level, description: old.description,
          visibility: old.visibility, allowDownload: old.allow_download, hidden: old.hidden,
        };
        for (const k of Object.keys(after)) if (after[k] !== before[k]) changed[k] = after[k];
        if (JSON.stringify([...classIds].sort((a, b) => a - b)) !== JSON.stringify(oldClasses)) changed.classIds = classIds;
        await client.query(
          `UPDATE books SET title=$2, subject_id=$3, level=$4, description=$5, source=$6, drive_file_id=$7, storage_key=$8, file_size=$9,
                  original_name=$10, visibility=$11, allow_download=$12, hidden=$13, sort_order=$14, updated_at=now()
            WHERE id=$1`,
          [id, title, subjectId, level, description, source, driveAfter, keyAfter, sizeAfter, nameAfter, visibility, allowDownload, hidden, sortOrder],
        );
        summary = { title, changed };
      }
    } catch (err) {
      if (isUniqueViolation(err)) throw new BookError("That uploaded file is already used by another book.");
      throw err;
    }
    await client.query("DELETE FROM book_classes WHERE book_id = $1", [bookId]);
    for (const classId of classIds) await client.query("INSERT INTO book_classes (book_id, class_id) VALUES ($1, $2)", [bookId, classId]);
    await audit(client, actor, bookId, action, summary);
    return { id: bookId };
  });
  if (oldKeyToDelete) await deleteObject(oldKeyToDelete).catch((err) => console.error("[books] could not delete the replaced file:", (err as Error).message));
  return saved;
}

export async function setBookHidden(actor: BookViewer, id: number, hidden: boolean): Promise<void> {
  await withTransaction(async (client) => {
    await lockForEdit(client, actor, id);
    await client.query("UPDATE books SET hidden = $2, updated_at = now() WHERE id = $1", [id, hidden]);
    await audit(client, actor, id, hidden ? "hide" : "unhide", {});
  });
}

export async function deleteBook(actor: BookViewer, id: number): Promise<void> {
  const key = await withTransaction(async (client) => {
    const old = await lockForEdit(client, actor, id);
    await client.query("DELETE FROM books WHERE id = $1", [id]); // covers and class links go with it (ON DELETE CASCADE)
    await audit(client, actor, id, "delete", { title: old.title, source: old.source });
    return (old.storage_key as string | null) ?? null;
  });
  if (key) await deleteObject(key).catch((err) => console.error("[books] could not delete the file:", (err as Error).message));
}

export async function moveBook(actor: BookViewer, id: number, direction: "up" | "down"): Promise<void> {
  await withTransaction(async (client) => {
    const row = await lockForEdit(client, actor, id);
    const siblings = (await client.query(
      "SELECT id FROM books WHERE subject_id IS NOT DISTINCT FROM $1 ORDER BY sort_order, title, id",
      [row.subject_id],
    )).rows.map((r) => r.id as number);
    const at = siblings.indexOf(id);
    const to = direction === "up" ? at - 1 : at + 1;
    if (at < 0 || to < 0 || to >= siblings.length) return; // already first / last
    [siblings[at], siblings[to]] = [siblings[to], siblings[at]];
    // Renumber the whole subject 1..n so equal numbers can never make a swap a no-op.
    await client.query(
      "UPDATE books SET sort_order = t.n FROM (SELECT x.id, x.n FROM unnest($1::int[]) WITH ORDINALITY AS x(id, n)) t WHERE books.id = t.id",
      [siblings],
    );
    await audit(client, actor, id, "reorder", { direction });
  });
}

export async function saveBookCover(actor: BookViewer, id: number, bytes: Buffer): Promise<void> {
  assertStaff(actor);
  // Cheap checks first, BEFORE any decoding: size, then the real type from the first bytes (no SVG, GIF, HTML).
  if (!bytes || bytes.length === 0) throw new BookError("The picture is empty.");
  if (bytes.length > BOOK_COVER_MAX_BYTES) throw new BookError("The cover picture is too big. The limit is 1 MB.");
  if (!detectImageType(bytes)) throw new BookError("Only JPEG, PNG or WebP pictures can be used as a cover.");
  const open = () => sharp(bytes, { limitInputPixels: SITE_IMAGE_MAX_PIXELS, failOn: "error", animated: false });
  let webp: Buffer;
  try {
    const meta = await open().metadata();
    if (!meta.width || !meta.height) throw new Error("no size");
    // rotate() applies the EXIF turn; sharp keeps NO metadata unless withMetadata() is called (it never is).
    webp = await open().rotate().resize({ width: 400, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
  } catch {
    throw new BookError("The picture could not be read. Please save it again as JPEG, PNG or WebP.");
  }
  await withTransaction(async (client) => {
    await lockForEdit(client, actor, id);
    await client.query(
      `INSERT INTO book_covers (book_id, data) VALUES ($1, $2)
       ON CONFLICT (book_id) DO UPDATE SET data = EXCLUDED.data, mime = 'image/webp', updated_at = now()`,
      [id, webp],
    );
    await client.query("UPDATE books SET updated_at = now() WHERE id = $1", [id]);
    await audit(client, actor, id, "edit", { changed: { cover: "changed" } });
  });
}

export async function removeBookCover(actor: BookViewer, id: number): Promise<void> {
  await withTransaction(async (client) => {
    await lockForEdit(client, actor, id);
    await client.query("DELETE FROM book_covers WHERE book_id = $1", [id]);
    await client.query("UPDATE books SET updated_at = now() WHERE id = $1", [id]);
    await audit(client, actor, id, "edit", { changed: { cover: "removed" } });
  });
}

/** The viewer record for the signed-in user (what listBooksFor and friends take). */
export function bookViewerOf(user: { id: number; role: "student" | "teacher" | "admin"; classId?: number | null }): BookViewer {
  return { id: user.id, role: user.role, classId: user.classId ?? null };
}
