"use server";
// Staff actions for the Books library (the Hakimov or an approved teacher): save (add / edit), hide / unhide, delete, move.
// Every action calls requireStaff() as its very first await. The person acting is ALWAYS the logged-in user (never an id, role
// or "creator" sent by the browser). lib/books.ts checks again who may change which book (admin: any; teacher: only their own).
// The form is read defensively: ids are positive whole numbers, choices come from allow-lists, class ids must exist.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { listClasses } from "@/lib/classes";
import { listSubjects } from "@/lib/admin/subjects";
import { BOOK_COVER_MAX_BYTES, BOOK_DESCRIPTION_MAX, BOOK_TITLE_MAX, BookError, deleteBook, moveBook, parseDriveFileId, saveBook, saveBookCover, setBookHidden } from "@/lib/books";
import { KEY_PATTERN, statObject, storageConfigured } from "@/lib/storage";

export type BookActionState = { error?: string; notice?: string; savedId?: number };

const LEVELS = ["AS", "A2", "both"] as const;
const VISIBILITIES = ["students", "classes", "teachers"] as const;
const SOURCES = ["drive", "upload"] as const;

/** Who is acting, taken from the session only. */
function actorOf(staff: { id: number; role: string }) {
  return { id: staff.id, role: staff.role as "admin" | "teacher" };
}

/** A positive whole number from a form field, or null. */
function positiveInt(value: FormDataEntryValue | null): number | null {
  if (typeof value !== "string" || !/^\d{1,9}$/.test(value.trim())) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function oneOf<T extends string>(value: FormDataEntryValue | null, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

function text(value: FormDataEntryValue | null, max: number): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max) : "";
}

function refresh() {
  revalidatePath("/books");
  revalidatePath("/admin/books");
}

function messageOf(err: unknown): string {
  if (err instanceof BookError) return err.message;
  console.error("[books] failed:", err instanceof Error ? err.message : "unknown error");
  return "Something went wrong, so nothing was changed. Please try again.";
}

/** Add a book (no `id` field) or change one (`id` = its number). */
export async function saveBookAction(_prev: BookActionState, formData: FormData): Promise<BookActionState> {
  const staff = await requireStaff();
  const actor = actorOf(staff);

  const rawId = formData.get("id");
  const id = rawId === null || rawId === "" ? undefined : positiveInt(rawId);
  if (id === null) return { error: "Unknown book." };

  const title = text(formData.get("title"), BOOK_TITLE_MAX);
  if (!title) return { error: "Please type a title." };

  // Subject: none, or one that exists in the subjects table.
  let subjectId: number | null = null;
  if (String(formData.get("subject_id") ?? "") !== "") {
    subjectId = positiveInt(formData.get("subject_id"));
    const subjects = await listSubjects();
    if (subjectId === null || !subjects.some((s) => s.id === subjectId)) return { error: "Please choose a subject from the list." };
  }

  const levelRaw = String(formData.get("level") ?? "");
  const level = levelRaw === "" ? null : oneOf(levelRaw, LEVELS);
  if (levelRaw !== "" && !level) return { error: "Please choose AS, A2 or both." };

  const source = oneOf(formData.get("source"), SOURCES);
  if (!source) return { error: "Please choose where the book comes from." };

  const visibility = oneOf(formData.get("visibility"), VISIBILITIES);
  if (!visibility) return { error: "Please choose who can see this book." };

  // Classes: only real ones, and at least one when the book is for chosen classes.
  let classIds: number[] = [];
  if (visibility === "classes") {
    const existing = new Set((await listClasses()).map((c) => c.id));
    classIds = [...new Set(formData.getAll("class_ids").map(positiveInt).filter((n): n is number => n !== null && existing.has(n)))];
    if (classIds.length === 0) return { error: "Please tick at least one class." };
  }

  const input: Record<string, unknown> = {
    title,
    subjectId,
    level,
    description: text(formData.get("description"), BOOK_DESCRIPTION_MAX),
    source,
    visibility,
    classIds,
    allowDownload: formData.get("allow_download") === "on",
    hidden: formData.get("hidden") === "on",
  };

  if (source === "drive") {
    const fileId = parseDriveFileId(text(formData.get("drive_link"), 500));
    if (!fileId) return { error: "That does not look like a Google Drive file link. Paste the link from Drive's Share button." };
    input.driveUrl = fileId; // saveBook parses a bare id or a link; we store only the id
  } else {
    // An upload: the PDF was already sent by the upload route, which returned a random storage key. A new book needs one; an
    // existing upload book may keep its file (no key sent). A made-up key (no such object) is refused.
    const storageKey = text(formData.get("storage_key"), 300);
    if (storageKey) {
      if (!storageConfigured()) return { error: "File upload is not set up yet. Use a Google Drive link instead." };
      if (!KEY_PATTERN.test(storageKey)) return { error: "That upload is not valid. Please choose the PDF again." };
      let exists = false;
      try {
        exists = Boolean(await statObject(storageKey));
      } catch {
        exists = false;
      }
      if (!exists) return { error: "That upload was not found. Please choose the PDF again." };
      input.storageKey = storageKey;
      input.originalName = text(formData.get("original_name"), 200);
    }
  }

  let savedId: number;
  try {
    savedId = (await saveBook(actor, input, id)).id;
  } catch (err) {
    return { error: messageOf(err) };
  }

  // The cover goes in after the book is saved. If the cover is refused the book is still saved: say so.
  const cover = formData.get("cover");
  if (cover instanceof File && cover.size > 0) {
    let problem = "";
    if (cover.size > BOOK_COVER_MAX_BYTES) problem = "it is bigger than 1 MB";
    else {
      try {
        await saveBookCover(actor, savedId, Buffer.from(await cover.arrayBuffer()));
      } catch (err) {
        problem = err instanceof BookError ? err.message : "it could not be read";
      }
    }
    if (problem) {
      refresh();
      return { savedId, error: `Book saved, but the cover was refused: ${problem}` };
    }
  }

  refresh();
  redirect("/admin/books");
}

/** Hide (hidden = "1") or show (hidden = "0") one book. */
export async function setBookHiddenAction(_prev: BookActionState, formData: FormData): Promise<BookActionState> {
  const staff = await requireStaff();
  const id = positiveInt(formData.get("id"));
  if (!id) return { error: "Unknown book." };
  try {
    await setBookHidden(actorOf(staff), id, formData.get("hidden") === "1");
  } catch (err) {
    return { error: messageOf(err) };
  }
  refresh();
  return {};
}

export async function deleteBookAction(_prev: BookActionState, formData: FormData): Promise<BookActionState> {
  const staff = await requireStaff();
  const id = positiveInt(formData.get("id"));
  if (!id) return { error: "Unknown book." };
  try {
    await deleteBook(actorOf(staff), id);
  } catch (err) {
    return { error: messageOf(err) };
  }
  refresh();
  return {};
}

/** Move one book up or down inside its subject. */
export async function moveBookAction(_prev: BookActionState, formData: FormData): Promise<BookActionState> {
  const staff = await requireStaff();
  const id = positiveInt(formData.get("id"));
  const direction = oneOf(formData.get("direction"), ["up", "down"] as const);
  if (!id || !direction) return { error: "Unknown book." };
  try {
    await moveBook(actorOf(staff), id, direction);
  } catch (err) {
    return { error: messageOf(err) };
  }
  refresh();
  return {};
}
