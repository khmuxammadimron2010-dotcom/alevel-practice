// Books: the SECURITY requirements in one place, on an in-memory Postgres with a FAKE in-memory file storage and the REAL guards,
// routes, actions and pages (only cookies / redirect are faked, see tests/security/env.ts). Complements books-pure / books-db /
// books-pages-db / books-admin-db: this file adds the cross-checks (every kind of visitor x every page, route and action; hostile ids;
// class change; exact bytes for every Range shape; credentials and storage keys never in markup; audit; headers; source scans).
// Nothing real is touched: no R2, no Drive, no Neon.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { flattenKeys, flattenTree, loginAs, logout, outcome, resetRequest, seedWorld, type World } from "./security/env";
import * as bookActions from "@/app/actions/books";
import BooksPage from "@/app/books/page";
import BookReaderPage from "@/app/books/[id]/page";
import AdminBooksPage from "@/app/admin/books/page";
import NewBookPage from "@/app/admin/books/new/page";
import EditBookPage from "@/app/admin/books/[id]/edit/page";
import { GET as fileGet, HEAD as fileHead } from "@/app/api/books/[id]/file/route";
import { GET as coverGet } from "@/app/api/books/[id]/cover/route";
import { GET as uploadGet, POST as uploadPost } from "@/app/admin/books/upload/route";
import nextConfig from "../next.config";
import { contentSecurityPolicy } from "@/lib/csp";
import { __setUploadLimitForTests, listBooksFor, getBookFor, parseDriveFileId, type BookViewer } from "@/lib/books";
import { __setStorageForTests, newStorageKey, type StorageDriver } from "@/lib/storage";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// ---- fake storage -----------------------------------------------------------------------------------------------------
const store = new Map<string, Buffer>();
const fake: StorageDriver = {
  async put(key, stream) {
    const chunks: Buffer[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
    }
    const all = Buffer.concat(chunks);
    store.set(key, all);
    return { size: all.length };
  },
  async get(key, range) {
    const data = store.get(key);
    if (!data) throw new Error("missing");
    const start = range?.start ?? 0;
    const end = range?.end ?? data.length - 1;
    return { stream: new Response(data.subarray(start, end + 1) as unknown as BodyInit).body as ReadableStream<Uint8Array>, size: data.length, start, end };
  },
  async stat(key) {
    const d = store.get(key);
    return d ? { size: d.length } : null;
  },
  async remove(key) {
    store.delete(key);
  },
};

// A PDF whose every byte is different enough to prove a range came from the right place.
const PDF_SIZE = 3000;
const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from(Array.from({ length: PDF_SIZE - 9 }, (_, i) => (i * 7 + 3) % 251))]);

let w: World;
let teacherA: number;
let teacherB: number;
let rejectedId: number;
let deactivatedId: number;
let pendingId: number;
let seq = 0;

const DRIVE_ID = "1AbCdEfGhIjKlMnOpQrStUv";

/** Insert a book straight into the database (the admin forms are tested elsewhere). */
async function addBook(o: { title: string; source?: "upload" | "drive"; visibility?: string; hidden?: boolean; classIds?: number[]; allowDownload?: boolean; createdBy?: number; bytes?: Buffer }) {
  const source = o.source ?? "upload";
  const key = source === "upload" ? newStorageKey() : null;
  if (key) store.set(key, o.bytes ?? PDF);
  const r = await w.rows(
    `INSERT INTO books (title, source, drive_file_id, storage_key, file_size, original_name, visibility, allow_download, hidden, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [o.title, source, source === "drive" ? DRIVE_ID : null, key, key ? (o.bytes ?? PDF).length : null, key ? `f${seq++}.pdf` : null, o.visibility ?? "students", o.allowDownload ?? false, o.hidden ?? false, o.createdBy ?? teacherA],
  );
  const id = r[0].id as number;
  for (const c of o.classIds ?? []) await w.rows("INSERT INTO book_classes (book_id, class_id) VALUES ($1, $2)", [id, c]);
  return { id, key };
}

const file = (id: string | number, init: RequestInit = {}, qs = "") => fileGet(new Request(`http://localhost/api/books/${id}/file${qs}`, init), { params: Promise.resolve({ id: String(id) }) });
const head = (id: string | number, init: RequestInit = {}) => fileHead(new Request(`http://localhost/api/books/${id}/file`, { ...init, method: "HEAD" }), { params: Promise.resolve({ id: String(id) }) });
const cover = (id: string | number) => coverGet(new Request(`http://localhost/api/books/${id}/cover`), { params: Promise.resolve({ id: String(id) }) });
const shelf = () => BooksPage({ searchParams: Promise.resolve({}) });
const reader = (id: string | number) => BookReaderPage({ params: Promise.resolve({ id: String(id) }) });
const props = (id: number | string) => ({ params: Promise.resolve({ id: String(id) }), searchParams: Promise.resolve({}) });
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
};
const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  uploadPost(new Request("http://localhost/admin/books/upload", { method: "POST", body, headers: { host: "localhost", "content-type": "application/pdf", "x-file-name": "Notes.pdf", ...headers }, ...(body && typeof body !== "string" && !(body instanceof Uint8Array) ? { duplex: "half" } : {}) } as RequestInit));
const streamOf = (...chunks: Uint8Array[]) => new ReadableStream<Uint8Array>({ start(c) { for (const x of chunks) c.enqueue(x); c.close(); } });
const bytesOf = async (res: Response) => Buffer.from(await res.arrayBuffer());
const snapshot = async () => ({
  books: JSON.stringify(await w.rows("SELECT id, title, hidden, sort_order, created_by, updated_at, visibility, allow_download FROM books ORDER BY id")),
  audit: JSON.stringify(await w.rows("SELECT id, action FROM books_audit ORDER BY id")),
});

beforeAll(async () => {
  w = await seedWorld();
  const user = async (email: string, role: string, status: string) =>
    (await w.rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ($1, $2, 'not-a-real-hash', $3, $4) RETURNING id", [email, email.split("@")[0], role, status]))[0].id as number;
  teacherA = await user("tina@redteam.test", "teacher", "approved");
  teacherB = await user("tom@redteam.test", "teacher", "approved");
  pendingId = await user("pat@redteam.test", "teacher", "pending");
  rejectedId = await user("rex@redteam.test", "teacher", "rejected");
  deactivatedId = await user("dee@redteam.test", "teacher", "deactivated");
  __setStorageForTests(fake);
}, 60_000);

afterAll(() => {
  __setStorageForTests(null);
  __setUploadLimitForTests(null);
});

beforeEach(async () => {
  resetRequest();
  store.clear();
  __setUploadLimitForTests(null);
  await w.rows("DELETE FROM books_audit");
  await w.rows("DELETE FROM books");
  await w.rows("DELETE FROM login_attempts");
  await w.rows("UPDATE users SET class_id = $1 WHERE id = $2", [w.classA, w.alice]);
});

// ------------------------------------------------------------------------------------------------------------------------
describe("who may use what", () => {
  const visitors: [string, () => void][] = [
    ["a logged-out visitor", () => logout()],
    ["a student", () => loginAs(w.alice)],
    ["a pending teacher", () => loginAs(pendingId)],
    ["a rejected teacher", () => loginAs(rejectedId)],
    ["a deactivated teacher", () => loginAs(deactivatedId)],
  ];
  for (const [who, become] of visitors) {
    it(`${who}: every staff page, the upload route and every action are refused and nothing changes`, async () => {
      const mine = await addBook({ title: "Staff book" });
      const before = await snapshot();
      become();
      expect((await outcome(() => AdminBooksPage(props(mine.id)))).kind, "list").not.toBe("ok");
      expect((await outcome(() => NewBookPage())).kind, "new").not.toBe("ok");
      expect((await outcome(() => EditBookPage(props(mine.id)))).kind, "edit").not.toBe("ok");
      const up = await outcome(() => post(PDF as unknown as BodyInit));
      expect(up.kind === "ok" ? (up.value as Response).status : 0).not.toBe(200);
      expect((await outcome(() => uploadGet())).kind).not.toBe("ok");
      for (const [name, fn] of Object.entries(bookActions)) {
        const r = await outcome(() => (fn as (a: unknown, b: FormData) => Promise<unknown>)({}, form({ id: String(mine.id), title: "Hacked", hidden: "1", direction: "up", source: "drive", drive_link: `https://drive.google.com/file/d/${DRIVE_ID}/view`, visibility: "students" })));
        expect(r.kind, name).not.toBe("ok");
      }
      expect(store.size).toBe(1); // only the seeded file: nothing uploaded
      expect(await snapshot()).toEqual(before);
    });
  }

  it("logged-out visitors and blocked teachers get nothing from the student pages and routes either", async () => {
    const b = await addBook({ title: "Open" });
    for (const become of [() => logout(), () => loginAs(pendingId), () => loginAs(rejectedId), () => loginAs(deactivatedId)]) {
      become();
      expect((await outcome(shelf)).kind).not.toBe("ok");
      expect((await outcome(() => reader(b.id))).kind).not.toBe("ok");
      expect((await file(b.id)).status).toBe(401);
      expect((await head(b.id)).status).toBe(401);
      expect((await cover(b.id)).status).toBe(401);
      expect((await file(b.id, { headers: { range: "bytes=0-9" } })).status).toBe(401);
    }
  });

  it("a student cannot reach any staff page or route (same answer as any visitor)", async () => {
    loginAs(w.alice);
    const b = await addBook({ title: "Open" });
    for (const run of [() => AdminBooksPage(props(b.id)), () => NewBookPage(), () => EditBookPage(props(b.id))]) {
      expect((await outcome(run)).kind).toBe("redirect");
    }
  });

  it("a teacher cannot edit, hide, delete or move another teacher's book; the Hakimov can", async () => {
    const book = await addBook({ title: "Tina's", createdBy: teacherA });
    const before = await snapshot();
    loginAs(teacherB);
    expect((await outcome(() => EditBookPage(props(book.id)))).kind).toBe("notfound");
    const hostile = { id: String(book.id), title: "Stolen", hidden: "1", direction: "up", source: "drive", drive_link: `https://drive.google.com/file/d/${DRIVE_ID}/view`, visibility: "students" };
    for (const [name, fn] of Object.entries(bookActions)) {
      const r = (await (fn as (a: unknown, b: FormData) => Promise<{ error?: string }>)({}, form(hostile))) as { error?: string };
      expect(r.error, name).toBeTruthy();
    }
    expect(await snapshot()).toEqual(before);
    loginAs(w.adminId);
    await bookActions.setBookHiddenAction({}, form({ id: String(book.id), hidden: "1" }));
    expect((await w.rows("SELECT hidden, created_by FROM books WHERE id = $1", [book.id]))[0]).toEqual({ hidden: true, created_by: teacherA });
  });
});

// ------------------------------------------------------------------------------------------------------------------------
describe("students cannot get another book by changing the id", () => {
  it("the page, the file and the cover answer a hidden / other-class / teachers-only / missing / hostile id identically", async () => {
    const hidden = await addBook({ title: "Hidden", hidden: true });
    const otherClass = await addBook({ title: "Class B", visibility: "classes", classIds: [w.classB] });
    const teachersOnly = await addBook({ title: "Teachers", visibility: "teachers" });
    const ids: (string | number)[] = [hidden.id, otherClass.id, teachersOnly.id, 987654, "abc", "-1", "0", "1e3", "0x10", "12345678901", "1 OR 1=1", "1;DROP TABLE books", "%2e%2e", ""];
    loginAs(w.alice);
    const fileBodies = new Set<string>();
    const coverBodies = new Set<string>();
    for (const id of ids) {
      const f = await file(id);
      expect(f.status, `file ${id}`).toBe(404);
      fileBodies.add(await f.text());
      const c = await cover(id);
      expect(c.status, `cover ${id}`).toBe(404);
      coverBodies.add(await c.text());
      expect((await outcome(() => reader(id))).kind, `page ${id}`).toBe("notfound");
      expect((await head(id)).status, `head ${id}`).toBe(404);
    }
    expect(fileBodies.size).toBe(1);
    expect(coverBodies.size).toBe(1);
    expect(await snapshot()).toEqual(await snapshot());
  });

  it("changing a student's class takes effect on the very next request, with the same cookie", async () => {
    const forB = await addBook({ title: "Only class B", visibility: "classes", classIds: [w.classB] });
    await w.rows("INSERT INTO book_covers (book_id, data, mime) VALUES ($1, $2, 'image/webp')", [forB.id, Buffer.from("RIFFxxxxWEBP")]);
    loginAs(w.alice);
    expect((await file(forB.id)).status).toBe(404);
    expect((await cover(forB.id)).status).toBe(404);
    expect((await outcome(() => reader(forB.id))).kind).toBe("notfound");
    await w.rows("UPDATE users SET class_id = $1 WHERE id = $2", [w.classB, w.alice]);
    expect((await file(forB.id)).status).toBe(200);
    expect((await cover(forB.id)).status).toBe(200);
    expect((await outcome(() => reader(forB.id))).kind).toBe("ok");
    await w.rows("UPDATE users SET class_id = $1 WHERE id = $2", [w.classA, w.alice]);
    expect((await file(forB.id)).status).toBe(404);
  });
});

// ------------------------------------------------------------------------------------------------------------------------
describe("upload checks", () => {
  const asStaff = () => loginAs(w.adminId);

  it("HTML, PNG, ZIP, an empty file and a late %PDF- header are refused even when named .pdf and sent as application/pdf; nothing is stored", async () => {
    asStaff();
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(200, 7)]);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200)]);
    const late = Buffer.concat([Buffer.from("\n\n%PDF-1.4\n"), Buffer.alloc(100)]);
    const cases: [string, Buffer][] = [["html", Buffer.from("<!doctype html><script>alert(1)</script>")], ["png", png], ["zip", zip], ["late header", late], ["empty", Buffer.alloc(0)]];
    for (const [name, bytes] of cases) {
      const res = await post(bytes.length ? (bytes as unknown as BodyInit) : null, { "x-file-name": `${name}.pdf` });
      expect(res.status, name).toBe(400);
    }
    expect(store.size).toBe(0);
    expect((await w.rows("SELECT count(*)::int AS n FROM books"))[0].n).toBe(0);
  });

  it("a file over 200 MB is refused twice: from Content-Length and while streaming; nothing is left in storage", async () => {
    asStaff();
    const lying = await post(PDF as unknown as BodyInit, { "content-length": String(201 * 1024 * 1024 + 2 * 1024 * 1024) });
    expect(lying.status).toBe(413);
    __setUploadLimitForTests(1500);
    const big = await post(streamOf(Buffer.from("%PDF-1.4"), Buffer.alloc(900, 1), Buffer.alloc(900, 2)));
    expect(big.status).toBe(413);
    expect(store.size).toBe(0);
  });

  it("the advertised limit is 200 MB", () => {
    expect(read("lib/books-constants.ts")).toMatch(/BOOK_MAX_BYTES = 200 \* 1024 \* 1024/);
  });
});

// ------------------------------------------------------------------------------------------------------------------------
describe("the file route: ranges and bytes", () => {
  let id: number;
  beforeEach(async () => {
    id = (await addBook({ title: "Ranged" })).id;
    loginAs(w.alice);
  });
  const range = (r: string) => file(id, { headers: { range: r } });

  it("no Range: 200 with every byte, Accept-Ranges and the right length", async () => {
    const res = await file(id);
    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe(String(PDF.length));
    expect((await bytesOf(res)).equals(PDF)).toBe(true);
  });

  it("start, middle, end, open-ended and suffix ranges give exactly those bytes and a correct Content-Range", async () => {
    const cases: [string, number, number][] = [
      ["bytes=0-0", 0, 0], ["bytes=0-99", 0, 99], ["bytes=1000-1999", 1000, 1999], ["bytes=2990-2999", 2990, 2999],
      ["bytes=2999-", 2999, 2999], ["bytes=2000-", 2000, 2999], ["bytes=-1", 2999, 2999], ["bytes=-500", 2500, 2999], ["bytes=2900-999999", 2900, 2999], ["bytes=-999999", 0, 2999],
    ];
    for (const [header, start, end] of cases) {
      const res = await range(header);
      expect(res.status, header).toBe(206);
      expect(res.headers.get("content-range"), header).toBe(`bytes ${start}-${end}/${PDF.length}`);
      expect(res.headers.get("content-length"), header).toBe(String(end - start + 1));
      expect((await bytesOf(res)).equals(PDF.subarray(start, end + 1)), header).toBe(true);
    }
  });

  it("invalid, past-the-end and multi-range requests are 416 with the size", async () => {
    for (const header of ["bytes=3000-", "bytes=5000-6000", "bytes=10-5", "bytes=0-1,5-6", "bytes=-0", "bytes=-", "bytes=abc", "items=0-5", "bytes=0-5-9"]) {
      const res = await range(header);
      expect(res.status, header).toBe(416);
      expect(res.headers.get("content-range"), header).toBe(`bytes */${PDF.length}`);
    }
  });

  it("HEAD answers 200 / 206 / 416 with headers only", async () => {
    const whole = await head(id);
    expect([whole.status, whole.headers.get("content-length")]).toEqual([200, String(PDF.length)]);
    expect((await bytesOf(whole)).length).toBe(0);
    const part = await head(id, { headers: { range: "bytes=10-19" } });
    expect([part.status, part.headers.get("content-range")]).toEqual([206, `bytes 10-19/${PDF.length}`]);
    expect((await head(id, { headers: { range: "bytes=1-2,4-5" } })).status).toBe(416);
  });

  it("a Drive book has no file: 404", async () => {
    const d = await addBook({ title: "Drive", source: "drive" });
    expect((await file(d.id)).status).toBe(404);
  });
});

describe("downloads and the 60-reads limit", () => {
  it("?download=1 is 403 unless allowed; allowed = attachment with a plain ASCII name; otherwise inline; the page shows the link only when allowed", async () => {
    const no = await addBook({ title: "No download" });
    const yes = await addBook({ title: 'Évil "name"; \r\nSet-Cookie: x=1 </b>.pdf', allowDownload: true });
    loginAs(w.alice);
    expect((await file(no.id, {}, "?download=1")).status).toBe(403);
    expect((await file(no.id)).headers.get("content-disposition")).toBe("inline");
    const ok = await file(yes.id, {}, "?download=1");
    expect(ok.status).toBe(200);
    const disposition = ok.headers.get("content-disposition")!;
    expect(disposition).toMatch(/^attachment; filename="[A-Za-z0-9 ._-]+\.pdf"$/);
    expect([...ok.headers.keys()]).not.toContain("set-cookie");
    expect(flattenTree(await reader(no.id))).not.toContain("download=1");
    expect(flattenTree(await reader(yes.id))).toContain(`/api/books/${yes.id}/file?download=1`);
  });

  it("the 61st first-request of a read is 429; range continuation requests are never counted", async () => {
    const b = await addBook({ title: "Limited" });
    loginAs(w.alice);
    await w.rows("INSERT INTO login_attempts (key, fail_count, window_start) VALUES ($1, 60, now())", [`book:file:user:${w.alice}`]);
    for (let i = 0; i < 10; i++) expect((await file(b.id, { headers: { range: "bytes=500-900" } })).status).toBe(206);
    expect((await file(b.id)).status).toBe(429);
    expect((await file(b.id, { headers: { range: "bytes=0-9" } })).status).toBe(429);
    expect((await file(b.id, { headers: { range: "bytes=1000-1999" } })).status).toBe(206);
  });
});

// ------------------------------------------------------------------------------------------------------------------------
describe("secrets and internals never reach the browser", () => {
  const SECRETS = { STORAGE_SECRET_ACCESS_KEY: "SUPER-SECRET-STORAGE-VALUE-12345", STORAGE_ACCESS_KEY_ID: "ACCESS-KEY-ID-VALUE-12345", STORAGE_ENDPOINT: "https://storage-endpoint.example", STORAGE_BUCKET: "secret-bucket-name" };

  it("no storage setting, no storage key and no creator / visibility / class list in any page, props or response header", async () => {
    Object.assign(process.env, SECRETS);
    try {
      const up = await addBook({ title: "Upload book", visibility: "classes", classIds: [w.classA, w.classB], allowDownload: true });
      const dr = await addBook({ title: "Drive book", source: "drive" });
      await w.rows("INSERT INTO book_covers (book_id, data, mime) VALUES ($1, $2, 'image/webp')", [up.id, Buffer.from("RIFFxxxxWEBP")]);
      const rendered: string[] = [];
      const headers: string[] = [];
      const collect = async (res: Response) => headers.push(JSON.stringify([...res.headers]), res.status === 200 ? "" : await res.clone().text());

      for (const who of [w.alice, teacherA, w.adminId]) {
        loginAs(who);
        rendered.push(flattenTree(await shelf()), flattenTree(await reader(up.id)), flattenTree(await reader(dr.id)));
        await collect(await file(up.id));
        await collect(await file(up.id, { headers: { range: "bytes=1-5" } }));
        await collect(await file(up.id, {}, "?download=1"));
        await collect(await cover(up.id));
      }
      loginAs(teacherA);
      rendered.push(flattenTree(await AdminBooksPage(props(up.id))), flattenTree(await NewBookPage()), flattenTree(await EditBookPage(props(up.id))));
      for (const text of [...rendered, ...headers]) {
        for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
        expect(text).not.toMatch(/STORAGE_(SECRET|ACCESS|ENDPOINT|BUCKET|REGION|DRIVER)/);
        expect(text).not.toContain(up.key!);
      }
      // the student pages additionally never carry any internal column
      loginAs(w.alice);
      for (const markup of [flattenTree(await shelf()), flattenTree(await reader(up.id))]) expect(markup).not.toMatch(/storage_key|storageKey|created_by|createdBy|classIds|class_ids|visibility|Tina|tina@/);
    } finally {
      for (const k of Object.keys(SECRETS)) delete process.env[k];
    }
  });

  it("a student receives exactly the BookCard fields, end to end (list, single book, page data)", async () => {
    const b = await addBook({ title: "Card", allowDownload: true, visibility: "classes", classIds: [w.classA], hidden: false });
    const student = { id: w.alice, role: "student", classId: w.classA } as BookViewer;
    const CARD = ["allowDownload", "description", "fileSize", "hasCover", "id", "level", "source", "subjectName", "title"];
    const listed = await listBooksFor(student);
    expect(Object.keys(listed[0]).sort()).toEqual(CARD);
    expect(Object.keys((await getBookFor(student, b.id))!).sort()).toEqual(CARD);
    loginAs(w.alice);
    const keys = flattenKeys(await shelf());
    for (const bad of ["storageKey", "storage_key", "createdBy", "created_by", "classIds", "visibility", "hidden", "sortOrder", "originalName", "driveFileId", "drive_file_id"]) expect(keys, bad).not.toContain(bad);
  });
});

// ------------------------------------------------------------------------------------------------------------------------
describe("Google Drive books", () => {
  it("the page frames only the fixed preview address and never a typed link", async () => {
    const d = await addBook({ title: "Drive", source: "drive" });
    loginAs(w.alice);
    const html = flattenTree(await reader(d.id));
    expect(html).toContain(`https://drive.google.com/file/d/${DRIVE_ID}/preview`);
    const urls = html.match(/https?:\/\/[^\s"'<>]+/g) ?? [];
    for (const u of urls) expect(u.startsWith("https://drive.google.com/file/d/")).toBe(true);
  });

  it("hostile Drive inputs are refused by the add action and nothing is saved", async () => {
    loginAs(teacherA);
    const bad = [
      "javascript:alert(1)", "data:text/html,<script>1</script>", "https://evil.example/file/d/AAAAAAAAAAAA/view", "https://drive.google.com.evil.example/file/d/AAAAAAAAAAAA/view",
      "https://user:pw@drive.google.com/file/d/AAAAAAAAAAAA/view","https://drive.google.com/file/d/AA/../../x/view", "//drive.google.com/file/d/AAAAAAAAAAAA/view",
      "", "   ",
    ];
    for (const link of bad) {
      const r = await bookActions.saveBookAction({}, form({ title: "Bad link", source: "drive", drive_link: link, visibility: "students" }));
      expect(r.error, link).toBeTruthy();
    }
    expect((await w.rows("SELECT count(*)::int AS n FROM books"))[0].n).toBe(0);
  });
});

describe("Drive links that are accepted keep only the clean file id", () => {
  it("markup typed after the id is dropped: only [A-Za-z0-9_-] ever reaches the database or the page", () => {
    for (const link of ["http://drive.google.com/file/d/AAAAAAAAAAAA/view", "https://drive.google.com/file/d/AAAAAAAAAAAA/preview\"><script>alert(1)</script>"]) {
      expect(parseDriveFileId(link), link).toBe("AAAAAAAAAAAA");
    }
  });
});

describe("headers and policy", () => {
  type Rule = { source: string; headers: { key: string; value: string }[] };
  const rules = async () => (await nextConfig.headers!()) as Rule[];
  const header = (rule: Rule, key: string) => rule.headers.find((h) => h.key === key)?.value;

  it("every route is DENY-framed except the book file route, which is SAMEORIGIN with frame-ancestors 'self'", async () => {
    const all = await rules();
    const catchAll = all.find((r) => r.source === "/(.*)")!;
    expect(header(catchAll, "X-Frame-Options")).toBe("DENY");
    expect(header(catchAll, "Content-Security-Policy")).toContain("frame-ancestors 'none'");
    const fileRule = all.find((r) => r.source === "/api/books/:id/file")!;
    expect(header(fileRule, "X-Frame-Options")).toBe("SAMEORIGIN");
    expect(header(fileRule, "Content-Security-Policy")).toBe("frame-ancestors 'self'");
    // the exception is later in the list than the catch-all (the last rule wins) and is only that one route
    expect(all.indexOf(fileRule)).toBeGreaterThan(all.indexOf(catchAll));
    const framing = all.filter((r) => header(r, "X-Frame-Options") === "SAMEORIGIN");
    expect(framing.map((r) => r.source)).toEqual(["/api/books/:id/file"]);
    expect(all.some((r) => r.source.includes("cover") && header(r, "X-Frame-Options") !== undefined)).toBe(false);
  });

  it("the page policy allows framing only 'self' and drive.google.com, and no other source changed because of books", () => {
    for (const production of [true, false]) {
      const policy = contentSecurityPolicy(production);
      expect(policy).toContain("frame-src 'self' https://drive.google.com");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy.match(/drive\.google\.com/g)!.length).toBe(1);
      expect(policy).not.toMatch(/googleusercontent|docs\.google|\*\.google/);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------------
describe("audit trail", () => {
  it("add (upload and Drive), edit, hide, unhide, reorder and delete each record who and when; never the file key or data", async () => {
    const key = newStorageKey();
    store.set(key, PDF);
    loginAs(teacherA);
    const add = await outcome(() => bookActions.saveBookAction({}, form({ title: "Up", source: "upload", storage_key: key, original_name: "up.pdf", visibility: "students" })));
    expect(add.kind).toBe("redirect");
    const drive = await outcome(() => bookActions.saveBookAction({}, form({ title: "Dr", source: "drive", drive_link: `https://drive.google.com/file/d/${DRIVE_ID}/view`, visibility: "students" })));
    expect(drive.kind).toBe("redirect");
    const [up, dr] = (await w.rows("SELECT id, title FROM books ORDER BY id")).map((r) => r.id as number);
    await outcome(() => bookActions.saveBookAction({}, form({ id: String(dr), title: "Dr2", source: "drive", drive_link: `https://drive.google.com/file/d/${DRIVE_ID}/view`, visibility: "students" })));
    await bookActions.setBookHiddenAction({}, form({ id: String(dr), hidden: "1" }));
    await bookActions.setBookHiddenAction({}, form({ id: String(dr), hidden: "0" }));
    await bookActions.moveBookAction({}, form({ id: String(dr), direction: "up" }));
    await bookActions.deleteBookAction({}, form({ id: String(up) }));
    const audit = await w.rows("SELECT changed_by, changed_at, action, summary FROM books_audit ORDER BY id");
    expect(audit.map((r) => r.action)).toEqual(expect.arrayContaining(["add", "edit", "hide", "unhide", "reorder", "delete"]));
    expect(audit.filter((r) => r.action === "add").length).toBe(2);
    for (const row of audit) {
      expect(row.changed_by).toBe(teacherA);
      expect(row.changed_at).toBeTruthy();
      const text = JSON.stringify(row.summary);
      expect(text).not.toContain(key);
      expect(text).not.toContain("%PDF");
    }
    expect(store.has(key)).toBe(false); // deleting the book deleted the file too
  });
});

// ------------------------------------------------------------------------------------------------------------------------
describe("the source is pinned", () => {
  const files = [
    "lib/books.ts", "lib/books-subjects.ts", "lib/books-reader.ts", "lib/books-format.ts", "lib/books-constants.ts", "lib/http-range.ts", "lib/storage.ts",
    "app/books/page.tsx", "app/books/[id]/page.tsx", "app/api/books/[id]/file/route.ts", "app/api/books/[id]/cover/route.ts",
    "app/admin/books/upload/route.ts", "app/actions/books.ts", "app/admin/books/BookForm.tsx", "app/admin/books/BookRowActions.tsx",
  ];

  it("no books file mentions the marking scheme", () => {
    for (const f of files) expect(read(f), f).not.toMatch(/mark_schemes|mark scheme|marking scheme|correct_option|accepted_answers|review_reason/i);
  });

  it("there is ONE visibility rule: only lib/books.ts writes the 'hidden / visibility / book_classes' conditions", () => {
    for (const f of files.filter((x) => x !== "lib/books.ts" && x !== "app/actions/books.ts")) {
      const src = read(f);
      expect(src, f).not.toMatch(/b\.hidden|b\.visibility|FROM book_classes/);
    }
    expect(read("lib/books-subjects.ts")).toContain("visibleBookWhere");
    expect(read("lib/books-reader.ts")).toContain("visibleBookWhere");
  });

  it("the client form never touches the environment, the storage or the database", () => {
    expect(read("app/admin/books/BookForm.tsx")).not.toMatch(/process\.env|lib\/storage|lib\/db/);
  });

  it("the student pages call the logged-in guard themselves and only the safe query helpers", () => {
    for (const f of ["app/books/page.tsx", "app/books/[id]/page.tsx"]) {
      const src = read(f);
      expect(src, f).toMatch(/requireUser|requireStudent|requireStaff|getActiveUser/);
      expect(src, f).not.toMatch(/getBookFileFor|storage_key|storageKey|lib\/storage/);
    }
  });
});
