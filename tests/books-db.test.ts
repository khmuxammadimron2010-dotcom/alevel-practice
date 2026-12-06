// Books on an in-memory Postgres with a FAKE in-memory file storage: visibility, saving rules, audit, cover pictures,
// the file and cover routes (Range, headers, rate limit) and the upload route. Real guards, real SQL; only the web layer
// (cookies, redirect) and the storage are faked. The real database and the real storage are never touched.
import sharp from "sharp";
import { beforeAll, beforeEach, afterAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { loginAs, logout, outcome, resetRequest, seedWorld, type World } from "./security/env";
import { GET as fileGet, HEAD as fileHead } from "@/app/api/books/[id]/file/route";
import { GET as coverGet } from "@/app/api/books/[id]/cover/route";
import { POST as uploadPost } from "@/app/admin/books/upload/route";
import {
  __setUploadLimitForTests, BookError, canEditBook, deleteBook, getBookFor, listBooksAdmin, listBooksFor, moveBook,
  removeBookCover, saveBook, saveBookCover, setBookHidden, type BookViewer,
} from "@/lib/books";
import { __setStorageForTests, newStorageKey, type StorageDriver } from "@/lib/storage";

// ---- a fake storage: a Map of key -> bytes -------------------------------------------------------------------------
const store = new Map<string, Buffer>();
let putDelayFails = false;
const fake: StorageDriver = {
  async put(key, stream) {
    const chunks: Buffer[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
    }
    if (putDelayFails) throw new Error("disk full");
    const all = Buffer.concat(chunks);
    store.set(key, all);
    return { size: all.length };
  },
  async get(key, range) {
    const data = store.get(key);
    if (!data) throw new Error("missing");
    const start = range?.start ?? 0;
    const end = range?.end ?? data.length - 1;
    const slice = data.subarray(start, end + 1);
    return { stream: new Response(slice as unknown as BodyInit).body as ReadableStream<Uint8Array>, size: data.length, start, end };
  },
  async stat(key) {
    const data = store.get(key);
    return data ? { size: data.length } : null;
  },
  async remove(key) {
    store.delete(key);
  },
};

const PDF = (n = 5000) => Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(n, 0x41)]);
const DRIVE = (c = "A") => `https://drive.google.com/file/d/${c.repeat(12)}/view`;

let w: World;
let t1: number;
let t2: number;
let admin: BookViewer & { role: "admin" };
let teacher1: BookViewer;
let teacher2: BookViewer;
let alice: BookViewer;
let bob: BookViewer;

const putPdf = (bytes = PDF()) => {
  const key = newStorageKey();
  store.set(key, bytes);
  return key;
};
const add = (actor: BookViewer, extra: Record<string, unknown> = {}) =>
  saveBook(actor, { title: "Book", source: "drive", driveUrl: DRIVE(), visibility: "students", ...extra });
const bookRow = async (id: number) => (await w.rows("SELECT * FROM books WHERE id = $1", [id]))[0];
const idOf = (r: { id: number }) => r.id;

const call = (route: typeof fileGet, id: string | number, init: RequestInit = {}, qs = "") =>
  route(new Request(`http://localhost/api/books/${id}/file${qs}`, init), { params: Promise.resolve({ id: String(id) }) });

beforeAll(async () => {
  w = await seedWorld();
  const user = async (email: string, role: string) =>
    (await w.rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ($1, $2, 'x', $3, 'approved') RETURNING id", [email, email.split("@")[0], role]))[0].id as number;
  t1 = await user("tess@redteam.test", "teacher");
  t2 = await user("tom@redteam.test", "teacher");
  admin = { id: w.adminId, role: "admin" };
  teacher1 = { id: t1, role: "teacher" };
  teacher2 = { id: t2, role: "teacher" };
  alice = { id: w.alice, role: "student", classId: w.classA };
  bob = { id: w.bob, role: "student", classId: w.classB };
  __setStorageForTests(fake);
}, 60_000);

afterAll(() => {
  __setStorageForTests(null);
  __setUploadLimitForTests(null);
});

beforeEach(async () => {
  resetRequest();
  store.clear();
  putDelayFails = false;
  __setUploadLimitForTests(null);
  await w.rows("DELETE FROM books_audit");
  await w.rows("DELETE FROM books");
  await w.rows("DELETE FROM login_attempts");
});

describe("visibility", () => {
  it("applies the rules for students, teachers and the admin", async () => {
    const stud = await add(admin, { title: "S" });
    const classA = await add(admin, { title: "A", visibility: "classes", classIds: [w.classA] });
    const forTeachers = await add(admin, { title: "T", visibility: "teachers" });
    const hidden = await add(admin, { title: "H", hidden: true });
    const t1Hidden = await add(teacher1, { title: "T1H", hidden: true });
    const ids = async (v: BookViewer) => (await listBooksFor(v, {})).map(idOf).sort((a, b) => a - b);
    const sort = (...a: number[]) => a.sort((x, y) => x - y);

    expect(await ids(alice)).toEqual(sort(stud.id, classA.id));
    expect(await ids(bob)).toEqual(sort(stud.id));
    expect(await ids({ id: 9999, role: "student", classId: null })).toEqual(sort(stud.id));
    expect(await ids(teacher2)).toEqual(sort(stud.id, classA.id, forTeachers.id));
    expect(await ids(teacher1)).toEqual(sort(stud.id, classA.id, forTeachers.id, t1Hidden.id));
    expect(await ids(admin)).toEqual(sort(stud.id, classA.id, forTeachers.id, hidden.id, t1Hidden.id));

    expect(await getBookFor(alice, classA.id)).not.toBeNull();
    for (const id of [classA.id, forTeachers.id, hidden.id, t1Hidden.id]) expect(await getBookFor(bob, id)).toBe(id === classA.id ? null : null);
    expect(await getBookFor(alice, forTeachers.id)).toBeNull();
    expect(await getBookFor(alice, 999999)).toBeNull();
    expect(await getBookFor(alice, Number.NaN)).toBeNull();
  });

  it("listBooksFor returns ONLY the student-safe fields", async () => {
    const key = putPdf();
    await add(admin, { source: "upload", storageKey: key, originalName: "x.pdf" });
    const [card] = await listBooksFor(alice, {});
    expect(Object.keys(card).sort()).toEqual(["allowDownload", "description", "fileSize", "hasCover", "id", "level", "source", "subjectName", "title"]);
    expect(JSON.stringify(card)).not.toContain(key);
  });

  it("search escapes % and _ and the subject filter works", async () => {
    await add(admin, { title: "100% Physics", subjectId: w.subjectId });
    await add(admin, { title: "Chemistry notes" });
    expect((await listBooksFor(alice, { q: "100%" })).length).toBe(1);
    expect((await listBooksFor(alice, { q: "%" })).length).toBe(1); // a literal %, not "everything"
    expect((await listBooksFor(alice, { q: "_" })).length).toBe(0);
    expect((await listBooksFor(alice, { q: "computer" })).length).toBe(1); // subject name
    expect((await listBooksFor(alice, { subjectId: w.subjectId })).length).toBe(1);
  });

  it("listBooksAdmin gives the admin shape with class ids in one query", async () => {
    const b = await add(admin, { visibility: "classes", classIds: [w.classB, w.classA] });
    const rows = await listBooksAdmin(admin, {});
    expect(rows[0]).toMatchObject({ id: b.id, visibility: "classes", classIds: [w.classA, w.classB].sort((x, y) => x - y), createdBy: w.adminId });
    expect(canEditBook(teacher1, { createdBy: t1 })).toBe(true);
    expect(canEditBook(teacher1, { createdBy: null })).toBe(false);
    expect(canEditBook(admin, { createdBy: null })).toBe(true);
    expect(canEditBook(alice, { createdBy: w.alice })).toBe(false);
  });
});

describe("saving", () => {
  it("validates and clamps everything", async () => {
    await expect(add(admin, { title: "   " })).rejects.toThrow(BookError);
    await expect(add(admin, { source: "other" })).rejects.toThrow(BookError);
    await expect(add(admin, { driveUrl: "https://evil.example/file/d/AAAAAAAAAAAA/view" })).rejects.toThrow(BookError);
    await expect(add(admin, { subjectId: 99999 })).rejects.toThrow("subject");
    await expect(add(admin, { visibility: "classes", classIds: [] })).rejects.toThrow("class");
    await expect(add(admin, { visibility: "classes", classIds: [99999] })).rejects.toThrow("class");
    await expect(saveBook(alice, { title: "x", source: "drive", driveUrl: DRIVE() })).rejects.toThrow(BookError);

    const { id } = await add(admin, { title: "  A\u0000 \u200Bbook\n  ", description: "d".repeat(900), level: "nonsense", visibility: "teachers", classIds: [w.classA], allowDownload: "on" });
    const row = await bookRow(id);
    expect(row.title).toBe("A book");
    expect((row.description as string).length).toBe(600);
    expect(row.level).toBeNull();
    expect(row.allow_download).toBe(true);
    expect(row.drive_file_id).toBe("A".repeat(12)); // only the id, never the address
    expect(JSON.stringify(row)).not.toContain("google.com");
    expect((await w.rows("SELECT count(*)::int AS n FROM book_classes"))[0].n).toBe(0); // teachers visibility ignores classes
    const long = await add(admin, { title: "T".repeat(300) });
    expect(((await bookRow(long.id)).title as string).length).toBe(160);
  });

  it("an upload needs a real, existing, unused storage key", async () => {
    await expect(add(admin, { source: "upload" })).rejects.toThrow("upload");
    await expect(add(admin, { source: "upload", storageKey: "../../etc/passwd" })).rejects.toThrow(BookError);
    await expect(add(admin, { source: "upload", storageKey: newStorageKey() })).rejects.toThrow("not found");
    const key = putPdf();
    const book = await add(admin, { source: "upload", storageKey: key, originalName: "C:\\x\\Notes é.pdf" });
    const row = await bookRow(book.id);
    expect(row.storage_key).toBe(key);
    expect(Number(row.file_size)).toBe(store.get(key)!.length);
    expect(row.original_name).toBe("Notes .pdf");
    expect(row.drive_file_id).toBeNull();
    await expect(add(teacher1, { source: "upload", storageKey: key })).rejects.toThrow("already used");
  });

  it("a teacher cannot edit someone else's book; created_by never changes", async () => {
    const mine = await add(teacher1, { title: "Mine" });
    const theirs = await add(admin, { title: "Admin's" });
    await expect(saveBook(teacher2, { title: "Hijack", source: "drive", driveUrl: DRIVE("B") }, mine.id)).rejects.toThrow("You can only edit your own books.");
    await expect(saveBook(teacher1, { title: "Hijack", source: "drive", driveUrl: DRIVE("B") }, theirs.id)).rejects.toThrow("You can only edit your own books.");
    await saveBook(teacher1, { title: "Mine v2", source: "drive", driveUrl: DRIVE("C"), visibility: "students" }, mine.id);
    await saveBook(admin, { title: "Mine v3", source: "drive", driveUrl: DRIVE("C"), visibility: "students" }, mine.id);
    const row = await bookRow(mine.id);
    expect(row.title).toBe("Mine v3");
    expect(row.created_by).toBe(t1);
    await expect(setBookHidden(teacher2, mine.id, true)).rejects.toThrow(BookError);
    await expect(deleteBook(teacher2, mine.id)).rejects.toThrow(BookError);
    await expect(moveBook(teacher2, mine.id, "up")).rejects.toThrow(BookError);
    await expect(saveBookCover(teacher2, mine.id, await sharp({ create: { width: 10, height: 10, channels: 3, background: "#fff" } }).png().toBuffer())).rejects.toThrow(BookError);
  });

  it("writes audit rows without file data and keeps the title after deletion", async () => {
    const key = putPdf();
    const b = await add(teacher1, { title: "Audited", source: "upload", storageKey: key });
    await saveBook(teacher1, { title: "Audited 2", source: "upload", description: "new", visibility: "students" }, b.id);
    await setBookHidden(teacher1, b.id, true);
    await setBookHidden(teacher1, b.id, false);
    await deleteBook(teacher1, b.id);
    const audit = await w.rows("SELECT action, changed_by, summary FROM books_audit ORDER BY id");
    expect(audit.map((a) => a.action)).toEqual(["add", "edit", "hide", "unhide", "delete"]);
    expect(audit.every((a) => a.changed_by === t1)).toBe(true);
    expect((audit[4].summary as { title: string }).title).toBe("Audited 2");
    expect(JSON.stringify(audit)).not.toContain(key);
    expect(JSON.stringify(audit[1].summary)).toContain("description");
  });

  it("editing keeps the file unless a new key is given, and replacing deletes the old object", async () => {
    const k1 = putPdf();
    const k2 = putPdf(PDF(9000));
    const b = await add(admin, { source: "upload", storageKey: k1 });
    await saveBook(admin, { title: "Same file", source: "upload", visibility: "students" }, b.id);
    expect((await bookRow(b.id)).storage_key).toBe(k1);
    await saveBook(admin, { title: "New file", source: "upload", storageKey: k2, visibility: "students" }, b.id);
    expect((await bookRow(b.id)).storage_key).toBe(k2);
    expect(store.has(k1)).toBe(false);
    expect(store.has(k2)).toBe(true);
  });

  it("delete removes the row, the cover and the stored object; moveBook swaps neighbours", async () => {
    const key = putPdf();
    const b = await add(admin, { source: "upload", storageKey: key });
    await saveBookCover(admin, b.id, await sharp({ create: { width: 20, height: 20, channels: 3, background: "#623697" } }).png().toBuffer());
    expect((await w.rows("SELECT count(*)::int AS n FROM book_covers"))[0].n).toBe(1);
    await deleteBook(admin, b.id);
    expect((await w.rows("SELECT count(*)::int AS n FROM book_covers"))[0].n).toBe(0);
    expect((await w.rows("SELECT count(*)::int AS n FROM books"))[0].n).toBe(0);
    expect(store.has(key)).toBe(false);

    const a = await add(admin, { title: "A" });
    const c = await add(admin, { title: "B" });
    const d = await add(admin, { title: "C" });
    const order = async () => (await listBooksFor(admin, {})).map((x) => x.title);
    expect(await order()).toEqual(["A", "B", "C"]);
    await moveBook(admin, d.id, "up");
    expect(await order()).toEqual(["A", "C", "B"]);
    await moveBook(admin, a.id, "up"); // already first: nothing happens
    await moveBook(admin, a.id, "down");
    expect(await order()).toEqual(["C", "A", "B"]);
    expect(c.id).toBeGreaterThan(0);
  });
});

describe("cover pictures", () => {
  it("re-encodes to a WebP of at most 400 px and refuses bad files", async () => {
    const b = await add(admin);
    const png = await sharp({ create: { width: 1000, height: 500, channels: 3, background: "#623697" } }).png().toBuffer();
    await saveBookCover(admin, b.id, png);
    const stored = Buffer.from((await w.rows("SELECT data FROM book_covers WHERE book_id = $1", [b.id]))[0].data as Uint8Array);
    const meta = await sharp(stored).metadata();
    expect([meta.format, meta.width]).toEqual(["webp", 400]);

    await expect(saveBookCover(admin, b.id, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).rejects.toThrow(BookError);
    await expect(saveBookCover(admin, b.id, await sharp({ create: { width: 10, height: 10, channels: 3, background: "#fff" } }).gif().toBuffer())).rejects.toThrow(BookError);
    await expect(saveBookCover(admin, b.id, Buffer.concat([png.subarray(0, 8), Buffer.alloc(1024 * 1024 + 1)]))).rejects.toThrow("1 MB");
    await expect(saveBookCover(admin, b.id, Buffer.alloc(0))).rejects.toThrow(BookError);
    await expect(saveBookCover(admin, b.id, Buffer.concat([png.subarray(0, 8), Buffer.from("garbage")]))).rejects.toThrow(BookError);

    loginAs(w.alice);
    const ok = await coverGet(new Request(`http://localhost/api/books/${b.id}/cover`), { params: Promise.resolve({ id: String(b.id) }) });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/webp");
    expect(ok.headers.get("cache-control")).toContain("private");
    await removeBookCover(admin, b.id);
    expect((await coverGet(new Request("http://localhost/x"), { params: Promise.resolve({ id: String(b.id) }) })).status).toBe(404);
  });
});

describe("the file route", () => {
  let key: string;
  let bookId: number;
  const bytes = PDF(5000);
  beforeEach(async () => {
    key = putPdf(bytes);
    bookId = (await add(admin, { source: "upload", storageKey: key, title: 'My "Book"/é' })).id;
  });

  it("401 when logged out", async () => {
    logout();
    expect((await call(fileGet, bookId)).status).toBe(401);
  });

  it("a student gets the whole file with the right headers; HEAD works", async () => {
    loginAs(w.alice);
    const res = await call(fileGet, bookId);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe("inline");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe(String(bytes.length));
    expect(res.headers.get("cache-control")).toContain("private");
    expect(JSON.stringify([...res.headers])).not.toContain(key);
    const head = await call(fileHead, bookId, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(bytes.length));
    expect((await head.arrayBuffer()).byteLength).toBe(0);
  });

  it("Range: 206, open-ended, suffix, and 416", async () => {
    loginAs(w.alice);
    const r1 = await call(fileGet, bookId, { headers: { range: "bytes=0-99" } });
    expect(r1.status).toBe(206);
    expect(r1.headers.get("content-range")).toBe(`bytes 0-99/${bytes.length}`);
    expect(r1.headers.get("content-length")).toBe("100");
    expect(Buffer.from(await r1.arrayBuffer()).equals(bytes.subarray(0, 100))).toBe(true);
    const r2 = await call(fileGet, bookId, { headers: { range: "bytes=4000-" } });
    expect(r2.status).toBe(206);
    expect(Buffer.from(await r2.arrayBuffer()).equals(bytes.subarray(4000))).toBe(true);
    const r3 = await call(fileGet, bookId, { headers: { range: "bytes=-10" } });
    expect(r3.status).toBe(206);
    expect(Buffer.from(await r3.arrayBuffer()).equals(bytes.subarray(bytes.length - 10))).toBe(true);
    const bad = await call(fileGet, bookId, { headers: { range: "bytes=999999-" } });
    expect(bad.status).toBe(416);
    expect(bad.headers.get("content-range")).toBe(`bytes */${bytes.length}`);
    expect((await call(fileGet, bookId, { headers: { range: "bytes=1-2,5-6" } })).status).toBe(416);
  });

  it("every way a student may not see a book answers the SAME 404", async () => {
    const hidden = (await add(admin, { source: "upload", storageKey: putPdf(), hidden: true })).id;
    const otherClass = (await add(admin, { source: "upload", storageKey: putPdf(), visibility: "classes", classIds: [w.classB] })).id;
    const teachersOnly = (await add(admin, { source: "upload", storageKey: putPdf(), visibility: "teachers" })).id;
    const drive = (await add(admin)).id;
    loginAs(w.alice);
    const bodies: string[] = [];
    for (const id of [hidden, otherClass, teachersOnly, drive, 999999, "abc", "1e3", "-1", "0x10", "12345678901"]) {
      const res = await call(fileGet, id);
      expect(res.status, String(id)).toBe(404);
      bodies.push(await res.text());
    }
    expect(new Set(bodies).size).toBe(1);
    // a teacher can read teachers-only books, the owner can read their hidden one
    loginAs(t2);
    expect((await call(fileGet, teachersOnly)).status).toBe(200);
    expect((await call(fileGet, hidden)).status).toBe(404);
    loginAs(w.adminId);
    expect((await call(fileGet, hidden)).status).toBe(200);
  });

  it("downloads only when the book allows it", async () => {
    loginAs(w.alice);
    const denied = await call(fileGet, bookId, {}, "?download=1");
    expect(denied.status).toBe(403);
    expect(JSON.stringify(await denied.json())).not.toContain(key);
    await saveBook(admin, { title: 'My "Book"/é', source: "upload", visibility: "students", allowDownload: true }, bookId);
    const ok = await call(fileGet, bookId, {}, "?download=1");
    expect(ok.status).toBe(200);
    const disposition = ok.headers.get("content-disposition")!;
    expect(disposition).toMatch(/^attachment; filename="[\x20-\x7e]+\.pdf"$/);
    expect(disposition).not.toContain("é");
  });

  it("is rate limited per user (60 reads per hour), counted only on the first request of a read", async () => {
    loginAs(w.alice);
    await w.rows("INSERT INTO login_attempts (key, fail_count, window_start) VALUES ($1, 59, now())", [`book:file:user:${w.alice}`]);
    // range requests that do not start at 0 are not counted
    for (let i = 0; i < 5; i++) expect((await call(fileGet, bookId, { headers: { range: "bytes=100-200" } })).status).toBe(206);
    expect((await call(fileGet, bookId)).status).toBe(200); // the 60th
    const blocked = await call(fileGet, bookId);
    expect(blocked.status).toBe(429);
    expect(await blocked.text()).toContain("Too many");
    loginAs(w.bob); // another user is not affected
    expect((await call(fileGet, bookId)).status).toBe(200);
  });
});

describe("the upload route", () => {
  const post = (body: BodyInit | Uint8Array | null, headers: Record<string, string> = {}, init: Record<string, unknown> = {}) =>
    uploadPost(new Request("http://localhost/admin/books/upload", { method: "POST", body: body as BodyInit | null, headers: { host: "localhost", "content-type": "application/pdf", "x-file-name": "Notes.pdf", ...headers }, ...init, ...(body && typeof body !== "string" && !(body instanceof Uint8Array) ? { duplex: "half" } : {}) } as RequestInit));
  const streamOf = (...chunks: Uint8Array[]) => new ReadableStream<Uint8Array>({ start(c) { for (const x of chunks) c.enqueue(x); c.close(); } });
  const asStaff = () => loginAs(w.adminId);

  it("refuses a cross-origin POST (403) before anything else, even logged out", async () => {
    logout();
    expect((await post(PDF(), { origin: "https://evil.example" })).status).toBe(403);
  });

  it("is staff only: logged out and students are turned away, nothing stored", async () => {
    logout();
    expect((await outcome(() => post(PDF()))).kind).toBe("redirect");
    loginAs(w.alice);
    expect((await outcome(() => post(PDF()))).kind).toBe("redirect");
    expect(store.size).toBe(0);
  });

  it("503 when storage is not set up", async () => {
    asStaff();
    __setStorageForTests(null);
    const prev = { mode: process.env.NODE_ENV, driver: process.env.STORAGE_DRIVER };
    process.env.STORAGE_DRIVER = "s3"; // forced but no credentials -> none
    try {
      const res = await post(PDF());
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "File storage is not set up" });
    } finally {
      if (prev.driver === undefined) delete process.env.STORAGE_DRIVER; else process.env.STORAGE_DRIVER = prev.driver;
      __setStorageForTests(fake);
    }
  });

  it("stores a valid PDF (admin and teacher) and returns the key, size and a safe name", async () => {
    for (const id of [w.adminId, t1]) {
      loginAs(id);
      const res = await post(PDF(2000), { "x-file-name": encodeURIComponent("../Physics é notes.pdf") });
      expect(res.status).toBe(200);
      const json = (await res.json()) as { storageKey: string; size: number; originalName: string };
      expect(json.storageKey).toMatch(/^[a-f0-9]{64}$/);
      expect(json.size).toBe(PDF(2000).length);
      expect(json.originalName).toBe("Physics notes.pdf");
      expect(store.get(json.storageKey)!.subarray(0, 5).toString()).toBe("%PDF-");
    }
    expect((await w.rows("SELECT count(*)::int AS n FROM books"))[0].n).toBe(0); // nothing saved to books here
  });

  it("refuses files that are not PDFs, whatever their name, and stores nothing", async () => {
    asStaff();
    const cases: Array<[string, Uint8Array]> = [
      ["html", Buffer.from("<html><script>alert(1)</script></html>")],
      ["png", Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)])],
      ["short", Buffer.from("%PD")],
      ["empty", Buffer.alloc(0)],
    ];
    for (const [name, bytes] of cases) {
      const res = await post(bytes.length === 0 ? null : bytes, { "x-file-name": `${name}.pdf` });
      expect(res.status, name).toBe(400);
    }
    // a PDF header split across tiny chunks is still accepted, and a bad one split across chunks is still refused
    expect((await post(streamOf(Buffer.from("%P"), Buffer.from("DF"), Buffer.from("-1.4 rest")))).status).toBe(200);
    expect((await post(streamOf(Buffer.from("%P"), Buffer.from("XF-"), Buffer.from("1.4")))).status).toBe(400);
    expect(store.size).toBe(1);
  });

  it("413 from Content-Length alone (nothing is read), and while streaming past the limit (partial object deleted)", async () => {
    asStaff();
    const lying = await post(PDF(10), { "content-length": String(300 * 1024 * 1024) });
    expect(lying.status).toBe(413);
    expect(store.size).toBe(0);

    __setUploadLimitForTests(1000);
    const big = await post(streamOf(Buffer.from("%PDF-1.4"), Buffer.alloc(600, 1), Buffer.alloc(600, 2)));
    expect(big.status).toBe(413);
    expect(store.size).toBe(0);
    expect((await post(PDF(500))).status).toBe(200); // under the lowered limit
  });

  it("a storage failure is a clean 500 and leaves nothing; uploads are rate limited", async () => {
    asStaff();
    putDelayFails = true;
    const res = await post(PDF(100));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("disk full");
    putDelayFails = false;
    await w.rows("INSERT INTO login_attempts (key, fail_count, window_start) VALUES ($1, 10, now()) ON CONFLICT (key) DO UPDATE SET fail_count = 10", [`book:upload:user:${w.adminId}`]);
    expect((await post(PDF(100))).status).toBe(429);
  });
});
