// Books management for staff (/admin/books, /new, /[id]/edit, the upload route and app/actions/books.ts): who may use it, who may change
// which book, hostile form values, the storage-not-set-up form, the audit trail and "no storage secret reaches the form".
// REAL guards, REAL actions / pages, real signed session cookies, in-memory Postgres, in-memory fake storage. Nothing real is touched.
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { flattenTree, loginAs, logout, outcome, resetRequest, seedWorld, type World } from "./security/env";
import * as bookActions from "@/app/actions/books";
import AdminBooksPage from "@/app/admin/books/page";
import NewBookPage from "@/app/admin/books/new/page";
import EditBookPage from "@/app/admin/books/[id]/edit/page";
import { BookForm } from "@/app/admin/books/BookForm";
import { POST as uploadPost } from "@/app/admin/books/upload/route";
import { __setStorageForTests, type StorageDriver } from "@/lib/storage";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let w: World;
let teacherA: number;
let teacherB: number;
let pendingId: number;

const DRIVE = "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view?usp=sharing";
const KEY_OK = "a".repeat(64);
const KEY_FAKE = "b".repeat(64);

const form = (fields: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const one of Array.isArray(v) ? v : [v]) f.append(k, one);
  return f;
};
const bookForm = (over: Record<string, string | string[]> = {}) =>
  form({ title: "Physics notes", subject_id: "", level: "AS", source: "drive", drive_link: DRIVE, visibility: "students", ...over });

/** In-memory storage so the "upload" source can be tested without any real storage. */
function fakeStorage(): StorageDriver & { objects: Map<string, number> } {
  const objects = new Map<string, number>();
  return {
    objects,
    async put(key, stream) {
      let size = 0;
      const reader = stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
      }
      objects.set(key, size);
      return { size };
    },
    async get() { throw new Error("not used"); },
    async stat(key) { return objects.has(key) ? { size: objects.get(key) as number } : null; },
    async remove(key) { objects.delete(key); },
  };
}
const storage = fakeStorage();

const rowsOf = (sql: string, params: unknown[] = []) => w.rows(sql, params);
const snapshot = async () => ({
  books: JSON.stringify(await rowsOf("SELECT id, title, hidden, sort_order, created_by, updated_at FROM books ORDER BY id")),
  audit: JSON.stringify(await rowsOf("SELECT id, action FROM books_audit ORDER BY id")),
});

async function addBook(as: number, title: string, over: Record<string, string | string[]> = {}): Promise<number> {
  loginAs(as);
  const result = await outcome(() => bookActions.saveBookAction({}, bookForm({ title, ...over })));
  expect(result.kind, `adding ${title}`).toBe("redirect");
  return (await rowsOf("SELECT id FROM books WHERE title = $1 ORDER BY id DESC LIMIT 1", [title]))[0].id as number;
}

beforeAll(async () => {
  w = await seedWorld();
  const user = async (email: string, role: string, status: string | null) =>
    (await w.rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ($1, $2, 'not-a-real-hash', $3, $4) RETURNING id", [email, email.split("@")[0], role, status]))[0].id as number;
  teacherA = await user("tina@redteam.test", "teacher", "approved");
  teacherB = await user("tom@redteam.test", "teacher", "approved");
  pendingId = await user("pat@redteam.test", "teacher", "pending");
  __setStorageForTests(storage);
}, 60_000);

afterAll(() => __setStorageForTests(null));

beforeEach(async () => {
  resetRequest();
  await w.rows("DELETE FROM books_audit");
  await w.rows("DELETE FROM books");
  storage.objects.clear();
  storage.objects.set(KEY_OK, 1234);
  __setStorageForTests(storage);
  delete process.env.STORAGE_DRIVER;
});

const actionList = () => Object.entries(bookActions).filter(([, fn]) => typeof fn === "function") as [string, (a: unknown, b: FormData) => Promise<unknown>][];

describe("(a) who may use the pages and actions", () => {
  const visitors: [string, () => void][] = [
    ["a logged-out visitor", () => logout()],
    ["a student", () => loginAs(w.alice)],
    ["a teacher waiting for approval", () => loginAs(pendingId)],
  ];
  for (const [who, become] of visitors) {
    it(`${who} is refused by every page, the upload route and every action, and nothing changes`, async () => {
      const id = await addBook(teacherA, "Existing book");
      resetRequest();
      const before = await snapshot();
      become();
      const props = { params: Promise.resolve({ id: String(id) }), searchParams: Promise.resolve({}) };
      expect((await outcome(() => AdminBooksPage(props))).kind, "list").not.toBe("ok");
      expect((await outcome(() => NewBookPage())).kind, "new").not.toBe("ok");
      expect((await outcome(() => EditBookPage(props))).kind, "edit").not.toBe("ok");
      const up = await outcome(async () => uploadPost(new Request("http://localhost/admin/books/upload", { method: "POST", body: "%PDF-1.4 x", headers: { "content-type": "application/pdf", "x-file-name": "a.pdf" } })));
      expect(up.kind === "ok" ? (up.value as Response).status : 0, "upload route").not.toBe(200);
      expect(actionList().length).toBe(4);
      for (const [name, fn] of actionList()) {
        const result = await outcome(() => fn({}, form({ id: String(id), title: "Hacked", hidden: "1", direction: "up", source: "drive", drive_link: DRIVE, visibility: "students" })));
        expect(result.kind, name).not.toBe("ok");
      }
      expect(await snapshot()).toEqual(before);
    });
  }

  it("an approved teacher and the Hakimov can open the list, the add page and (their own) edit page", async () => {
    const id = await addBook(teacherA, "Tina's book");
    const props = { params: Promise.resolve({ id: String(id) }), searchParams: Promise.resolve({}) };
    loginAs(teacherA);
    for (const [name, run] of [["list", () => AdminBooksPage(props)], ["new", () => NewBookPage()], ["edit", () => EditBookPage(props)]] as const) {
      expect((await outcome(run)).kind, `teacher ${name}`).toBe("ok");
    }
    loginAs(w.adminId);
    for (const [name, run] of [["list", () => AdminBooksPage(props)], ["new", () => NewBookPage()], ["edit", () => EditBookPage(props)]] as const) {
      expect((await outcome(run)).kind, `admin ${name}`).toBe("ok");
    }
  });
});

describe("(b) teachers change only their own books", () => {
  it("a teacher adds a book; it is recorded as theirs and holds only the Drive file id", async () => {
    const id = await addBook(teacherA, "Tina's book");
    const row = (await rowsOf("SELECT * FROM books WHERE id = $1", [id]))[0];
    expect(row.created_by).toBe(teacherA);
    expect(row.source).toBe("drive");
    expect(row.drive_file_id).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz");
    expect(row.storage_key).toBeNull();
    expect(JSON.stringify(row)).not.toContain("usp=sharing");
  });

  it("another teacher cannot open the edit page (not found) and every action refuses; the database is unchanged", async () => {
    const id = await addBook(teacherA, "Tina's book");
    const second = await addBook(teacherA, "Tina's second book");
    const before = await snapshot();
    loginAs(teacherB);
    const props = { params: Promise.resolve({ id: String(id) }), searchParams: Promise.resolve({}) };
    expect((await outcome(() => EditBookPage(props))).kind).toBe("notfound");

    const save = await bookActions.saveBookAction({}, bookForm({ id: String(id), title: "Stolen" }));
    expect(save.error).toMatch(/own books/i);
    for (const [fn, fields] of [
      [bookActions.setBookHiddenAction, { id: String(id), hidden: "1" }],
      [bookActions.deleteBookAction, { id: String(id) }],
      [bookActions.moveBookAction, { id: String(second), direction: "up" }],
    ] as const) {
      const result = (await fn({}, form(fields))) as { error?: string };
      expect(result.error, fn.name).toBeTruthy();
    }
    expect(await snapshot()).toEqual(before);
  });

  it("a teacher can see the other teacher's book in the list but only as 'View only'", async () => {
    await addBook(teacherA, "Tina's visible book");
    loginAs(teacherB);
    const page = await AdminBooksPage({ searchParams: Promise.resolve({}) });
    const text = flattenTree(page);
    expect(text).toContain("Tina's visible book");
    expect(text).toContain("View only");
  });

  it("a teacher edits, hides, shows, moves and deletes their own books", async () => {
    const first = await addBook(teacherA, "One");
    const second = await addBook(teacherA, "Two");
    loginAs(teacherA);
    const saved = await outcome(() => bookActions.saveBookAction({}, bookForm({ id: String(first), title: "One (new title)" })));
    expect(saved.kind).toBe("redirect");
    expect((await rowsOf("SELECT title FROM books WHERE id = $1", [first]))[0].title).toBe("One (new title)");

    expect(await bookActions.setBookHiddenAction({}, form({ id: String(first), hidden: "1" }))).toEqual({});
    expect((await rowsOf("SELECT hidden FROM books WHERE id = $1", [first]))[0].hidden).toBe(true);
    expect(await bookActions.setBookHiddenAction({}, form({ id: String(first), hidden: "0" }))).toEqual({});
    expect((await rowsOf("SELECT hidden FROM books WHERE id = $1", [first]))[0].hidden).toBe(false);

    const order = async () => (await rowsOf("SELECT id FROM books ORDER BY sort_order, id")).map((r) => r.id);
    expect(await order()).toEqual([first, second]);
    expect(await bookActions.moveBookAction({}, form({ id: String(second), direction: "up" }))).toEqual({});
    expect(await order()).toEqual([second, first]);

    expect(await bookActions.deleteBookAction({}, form({ id: String(first) }))).toEqual({});
    expect(await rowsOf("SELECT id FROM books WHERE id = $1", [first])).toHaveLength(0);
  });

  it("the Hakimov edits any book, and created_by stays the creator", async () => {
    const id = await addBook(teacherA, "Tina's book");
    loginAs(w.adminId);
    const props = { params: Promise.resolve({ id: String(id) }), searchParams: Promise.resolve({}) };
    expect((await outcome(() => EditBookPage(props))).kind).toBe("ok");
    const saved = await outcome(() => bookActions.saveBookAction({}, bookForm({ id: String(id), title: "Edited by the Hakimov", visibility: "teachers" })));
    expect(saved.kind).toBe("redirect");
    const row = (await rowsOf("SELECT title, created_by, visibility FROM books WHERE id = $1", [id]))[0];
    expect(row).toMatchObject({ title: "Edited by the Hakimov", created_by: teacherA, visibility: "teachers" });
    expect(await bookActions.setBookHiddenAction({}, form({ id: String(id), hidden: "1" }))).toEqual({});
    expect(await bookActions.deleteBookAction({}, form({ id: String(id) }))).toEqual({});
  });

  it("a creator, role or id sent by the browser is ignored", async () => {
    loginAs(teacherA);
    await bookActions.saveBookAction({}, bookForm({ title: "Forged", created_by: String(teacherB), role: "admin", user_id: String(w.adminId) })).catch(() => {});
    expect((await rowsOf("SELECT created_by FROM books WHERE title = 'Forged'"))[0].created_by).toBe(teacherA);
  });
});

describe("(c) hostile form values", () => {
  const refused = async (fields: Record<string, string | string[]>, message?: RegExp) => {
    loginAs(teacherA);
    const before = await snapshot();
    const result = await outcome(() => bookActions.saveBookAction({}, bookForm({ title: "Hostile", ...fields })));
    expect(result.kind).toBe("ok");
    const state = (result as { value: { error?: string } }).value;
    expect(state.error).toBeTruthy();
    if (message) expect(state.error).toMatch(message);
    expect(await snapshot()).toEqual(before);
  };

  it("a javascript: link, a non-Drive host and an empty link are refused", async () => {
    await refused({ drive_link: "javascript:alert(1)" }, /Drive/);
    await refused({ drive_link: "https://evil.example/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view" }, /Drive/);
    await refused({ drive_link: "" }, /Drive/);
  });

  it("'classes' with no classes, or only made-up class ids, is refused", async () => {
    await refused({ visibility: "classes" }, /class/i);
    await refused({ visibility: "classes", class_ids: ["99999", "abc", "-1"] }, /class/i);
  });

  it("a bad level, source, visibility, subject or id is refused", async () => {
    await refused({ level: "A3" });
    await refused({ source: "ftp" });
    await refused({ visibility: "everyone" });
    await refused({ subject_id: "99999" });
    await refused({ subject_id: "1; DROP TABLE books" });
    await refused({ title: "   " });
    loginAs(teacherA);
    expect((await bookActions.saveBookAction({}, bookForm({ id: "abc" }))).error).toBeTruthy();
    expect((await bookActions.setBookHiddenAction({}, form({ id: "-4", hidden: "1" }))).error).toBeTruthy();
  });

  it("a huge title and description are cut to the limits, not stored whole", async () => {
    loginAs(teacherA);
    const saved = await outcome(() => bookActions.saveBookAction({}, bookForm({ title: "T".repeat(5000), description: "D".repeat(5000) })));
    expect(saved.kind).toBe("redirect");
    const row = (await rowsOf("SELECT title, description FROM books ORDER BY id DESC LIMIT 1"))[0];
    expect(String(row.title).length).toBeLessThanOrEqual(160);
    expect(String(row.description).length).toBeLessThanOrEqual(600);
  });

  it("'classes' with real classes saves exactly those classes", async () => {
    const id = await addBook(teacherA, "Class book", { visibility: "classes", class_ids: [String(w.classA), "99999"] });
    expect((await rowsOf("SELECT class_id FROM book_classes WHERE book_id = $1", [id])).map((r) => r.class_id)).toEqual([w.classA]);
  });

  it("an upload book with a made-up storage key is refused; a real uploaded key is saved with its size", async () => {
    await refused({ source: "upload", storage_key: KEY_FAKE, original_name: "x.pdf" }, /not found|upload/i);
    await refused({ source: "upload", storage_key: "../../etc/passwd" }, /upload|valid/i);
    await refused({ source: "upload" }, /upload|PDF/i); // a new upload book needs its file
    const id = await addBook(teacherA, "Uploaded book", { source: "upload", storage_key: KEY_OK, original_name: "notes.pdf", drive_link: "" });
    const row = (await rowsOf("SELECT source, storage_key, file_size, drive_file_id FROM books WHERE id = $1", [id]))[0];
    expect(row).toMatchObject({ source: "upload", storage_key: KEY_OK, drive_file_id: null });
    expect(Number(row.file_size)).toBe(1234);
  });

  it("a refused cover does not lose the saved book", async () => {
    loginAs(teacherA);
    const f = bookForm({ title: "Covered" });
    f.append("cover", new File([Buffer.from("this is not a picture")], "cover.png", { type: "image/png" }));
    const result = await bookActions.saveBookAction({}, f);
    expect(result.error).toMatch(/^Book saved, but the cover was refused: /);
    expect(result.savedId).toBeGreaterThan(0);
    expect(await rowsOf("SELECT id FROM books WHERE title = 'Covered'")).toHaveLength(1);
  });
});

describe("(d) the form", () => {
  const props = { subjects: [{ id: 1, name: "Physics" }], classes: [{ id: 1, name: "Year 12A" }] };

  it("storage not set up: no upload input at all, a clear sentence, Drive still works", () => {
    const html = renderToStaticMarkup(createElement(BookForm, { ...props, storageConfigured: false }));
    expect(html).not.toContain("application/pdf");
    expect(html).not.toMatch(/Upload a PDF/);
    expect(html).toContain("File upload is not set up yet.");
    expect(html).toContain("Google Drive links work now.");
    expect(html).toContain("Google Drive link");
  });

  it("storage set up: the upload option is offered", () => {
    const html = renderToStaticMarkup(createElement(BookForm, { ...props, storageConfigured: true, initial: { title: "", subjectId: null, level: null, description: "", source: "upload", driveFileId: null, fileSize: null, visibility: "students", classIds: [], allowDownload: false, hidden: false } }));
    expect(html).toContain("Upload a PDF");
    expect(html).toContain('accept="application/pdf"');
    expect(html).not.toContain("File upload is not set up yet.");
  });

  it("the copyright notice is shown at the top of the form", () => {
    const html = renderToStaticMarkup(createElement(BookForm, { ...props, storageConfigured: true }));
    expect(html).toContain("Only add books the school has the right to share.");
    expect(html.indexOf("Only add books the school")).toBeLessThan(html.indexOf("Title"));
  });

  it("the pages hand the form only a yes / no about storage: no storage setting or secret reaches it", async () => {
        process.env.STORAGE_SECRET_ACCESS_KEY = "SUPER-SECRET-STORAGE-VALUE-12345";
    process.env.STORAGE_ACCESS_KEY_ID = "ACCESS-KEY-ID-VALUE-12345";
    process.env.STORAGE_ENDPOINT = "https://storage-endpoint.example";
    process.env.STORAGE_BUCKET = "secret-bucket-name";
    try {
      const id = await addBook(teacherA, "Storage check");
      loginAs(teacherA);
      const trees = [
        flattenTree(await NewBookPage()),
        flattenTree(await EditBookPage({ params: Promise.resolve({ id: String(id) }) })),
        renderToStaticMarkup(createElement(BookForm, { ...props, storageConfigured: true })),
      ].join("\n");
      for (const secret of ["SUPER-SECRET-STORAGE-VALUE", "ACCESS-KEY-ID-VALUE", "storage-endpoint.example", "secret-bucket-name"]) expect(trees).not.toContain(secret);
      expect(trees).not.toMatch(/STORAGE_(SECRET|ACCESS|ENDPOINT|BUCKET)|secret/i);
    } finally {
      for (const k of ["STORAGE_SECRET_ACCESS_KEY", "STORAGE_ACCESS_KEY_ID", "STORAGE_ENDPOINT", "STORAGE_BUCKET"]) delete process.env[k];
    }
    expect(read("app/admin/books/BookForm.tsx")).not.toMatch(/process\.env|lib\/storage|lib\/db/);
  });
});

describe("(e) the audit trail", () => {
  it("add, edit, hide, unhide, reorder and delete each write one row with who and when, and never file data", async () => {
    const a = await addBook(teacherA, "Audit A", { source: "upload", storage_key: KEY_OK, original_name: "a.pdf", drive_link: "" });
    const b = await addBook(teacherA, "Audit B");
    loginAs(teacherA);
    await outcome(() => bookActions.saveBookAction({}, bookForm({ id: String(b), title: "Audit B2" })));
    await bookActions.setBookHiddenAction({}, form({ id: String(b), hidden: "1" }));
    await bookActions.setBookHiddenAction({}, form({ id: String(b), hidden: "0" }));
    await bookActions.moveBookAction({}, form({ id: String(b), direction: "up" }));
    await bookActions.deleteBookAction({}, form({ id: String(a) }));

    const audit = await rowsOf("SELECT book_id, changed_by, changed_at, action, summary FROM books_audit ORDER BY id");
    const actions = audit.map((r) => r.action);
    for (const wanted of ["add", "edit", "hide", "unhide", "reorder", "delete"]) expect(actions, wanted).toContain(wanted);
    for (const row of audit) {
      expect(row.changed_by).toBe(teacherA);
      expect(row.changed_at).toBeTruthy();
      expect(JSON.stringify(row.summary)).not.toContain(KEY_OK);
    }
    // the deleted book's title survives in the audit
    expect(JSON.stringify(audit.find((r) => r.action === "delete")?.summary)).toContain("Audit A");
  });
});

describe("(f) the source is pinned", () => {
  it("every exported action calls requireStaff() as its first await and nothing else is trusted", () => {
    const source = read("app/actions/books.ts");
    const parts = source.split(/^export\s+async\s+function\s+/m).slice(1);
    expect(parts.length).toBe(4);
    for (const body of parts) expect(/\bawait\s+(\w+)/.exec(body.slice(body.indexOf("{")))?.[1], body.slice(0, 30)).toBe("requireStaff");
    expect(source).not.toMatch(/requireAdmin|getActiveUser|getCurrentUser|requireStudent/);
    expect(source).not.toMatch(/formData\.get\(["'](created_by|role|user_id|creator)["']\)/);
  });
});
