// The student side of Books (/books and /books/[id]) on a throw-away in-memory Postgres, with the REAL guards, queries and
// pages. Only the web framework layer (cookies, redirect, notFound) is faked. The real database is never touched.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { flattenTree, loginAs, logout, outcome, resetRequest, seedWorld, type World } from "./security/env";
import BooksPage from "@/app/books/page";
import BookReaderPage from "@/app/books/[id]/page";
import RootLayout from "@/app/layout";

let w: World;
let teacherId: number;
let counter = 0;
const ids: Record<string, number> = {};
const KEY = "abcdef0123456789abcdef0123456789";
const DRIVE_ID = "1AbCdEfGhIjKlMnOpQrStUv";

async function addBook(
  name: string,
  title: string,
  o: { visibility?: string; hidden?: boolean; classIds?: number[]; source?: "upload" | "drive"; allowDownload?: boolean; subjectId?: number | null; description?: string; cover?: boolean } = {},
) {
  const source = o.source ?? "upload";
  const r = await w.rows(
    `INSERT INTO books (title, subject_id, level, description, source, drive_file_id, storage_key, file_size, original_name, visibility, allow_download, hidden, created_by)
     VALUES ($1, $2, 'both', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [
      title, o.subjectId === undefined ? w.subjectId : o.subjectId, o.description ?? "", source,
      source === "drive" ? DRIVE_ID : null, source === "upload" ? KEY + String(counter++).padStart(4, "0") : null, source === "upload" ? 5_242_880 : null,
      source === "upload" ? "x.pdf" : null, o.visibility ?? "students", o.allowDownload ?? false, o.hidden ?? false, teacherId,
    ],
  );
  const id = r[0].id as number;
  for (const c of o.classIds ?? []) await w.rows("INSERT INTO book_classes (book_id, class_id) VALUES ($1, $2)", [id, c]);
  if (o.cover) await w.rows("INSERT INTO book_covers (book_id, data, mime) VALUES ($1, $2, 'image/webp')", [id, Buffer.from("RIFFxxxxWEBP")]);
  ids[name] = id;
}

const books = (sp: Record<string, string> = {}) => BooksPage({ searchParams: Promise.resolve(sp) });
const reader = (id: number | string) => BookReaderPage({ params: Promise.resolve({ id: String(id) }) });

beforeAll(async () => {
  w = await seedWorld();
  teacherId = (await w.rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ('tess@redteam.test', 'Tess', 'x', 'teacher', 'approved') RETURNING id"))[0].id as number;
  const math = (await w.rows("INSERT INTO subjects (name) VALUES ('Mathematics') RETURNING id"))[0].id as number;
  await addBook("open", "OpenBook Alpha", { description: "alpha description", cover: true });
  await addBook("hidden", "HiddenBook Beta", { hidden: true });
  await addBook("teachersOnly", "TeachersOnly Gamma", { visibility: "teachers" });
  await addBook("classA", "ClassA Delta", { visibility: "classes", classIds: [w.classA] });
  await addBook("classB", "ClassB Epsilon", { visibility: "classes", classIds: [w.classB] });
  await addBook("drive", "DriveBook Zeta", { source: "drive", allowDownload: true, subjectId: math });
  await addBook("download", "Download Eta", { allowDownload: true });
  await addBook("odd", "Odd 100% Theta_x", { subjectId: null });
}, 60_000);

beforeEach(() => resetRequest());

describe("who can open the pages", () => {
  it("logged-out visitors are sent to log in", async () => {
    logout();
    expect((await outcome(() => books())).kind).toBe("redirect");
    expect((await outcome(() => reader(ids.open))).kind).toBe("redirect");
  });

  it("students, a teacher and the admin all get the shelf", async () => {
    for (const who of [w.alice, teacherId, w.adminId]) {
      loginAs(who);
      expect((await outcome(() => books())).kind).toBe("ok");
    }
  });
});

describe("a student sees only what the rules allow", () => {
  it("own-class and open books show; hidden, teachers-only and other-class books never appear, not even their titles", async () => {
    loginAs(w.alice);
    const html = flattenTree(await books());
    expect(html).toContain("OpenBook Alpha");
    expect(html).toContain("ClassA Delta");
    expect(html).toContain("DriveBook Zeta");
    for (const hiddenTitle of ["HiddenBook Beta", "TeachersOnly Gamma", "ClassB Epsilon"]) expect(html).not.toContain(hiddenTitle);
  });

  it("the other class sees its own book instead", async () => {
    loginAs(w.bob);
    const html = flattenTree(await books());
    expect(html).toContain("ClassB Epsilon");
    expect(html).not.toContain("ClassA Delta");
  });

  it("the reader page of a hidden, teachers-only or other-class book is not found, like a missing one", async () => {
    loginAs(w.alice);
    for (const k of ["hidden", "teachersOnly", "classB"]) expect((await outcome(() => reader(ids[k]))).kind).toBe("notfound");
    expect((await outcome(() => reader(999999))).kind).toBe("notfound");
    expect((await outcome(() => reader("abc"))).kind).toBe("notfound");
    expect((await outcome(() => reader(ids.classA))).kind).toBe("ok");
  });

  it("a teacher cannot read someone else's hidden book; the admin can", async () => {
    await w.rows("UPDATE books SET created_by = $1 WHERE id = $2", [w.adminId, ids.hidden]);
    loginAs(teacherId);
    expect((await outcome(() => reader(ids.hidden))).kind).toBe("notfound");
    loginAs(w.adminId);
    expect((await outcome(() => reader(ids.hidden))).kind).toBe("ok");
    await w.rows("UPDATE books SET created_by = $1 WHERE id = $2", [teacherId, ids.hidden]);
  });
});

describe("search and subject filter", () => {
  it("filters by subject and by text", async () => {
    loginAs(w.alice);
    const maths = flattenTree(await books({ subject: String((await w.rows("SELECT id FROM subjects WHERE name = 'Mathematics'"))[0].id) }));
    expect(maths).toContain("DriveBook Zeta");
    expect(maths).not.toContain("OpenBook Alpha");
    const found = flattenTree(await books({ q: "alpha" }));
    expect(found).toContain("OpenBook Alpha");
    expect(found).not.toContain("Download Eta");
  });

  it("%, _ and markup in the search are plain text", async () => {
    loginAs(w.alice);
    expect(flattenTree(await books({ q: "%" }))).toContain("Odd 100% Theta_x");
    expect(flattenTree(await books({ q: "%" }))).not.toContain("OpenBook Alpha");
    expect(flattenTree(await books({ q: "_" }))).not.toContain("OpenBook Alpha");
    const evil = flattenTree(await books({ q: "<script>alert(1)</script>" }));
    expect(evil).toContain("No books match your search.");
  });

  it("a made-up subject value is ignored safely", async () => {
    loginAs(w.alice);
    expect((await outcome(() => books({ subject: "1; DROP TABLE books" }))).kind).toBe("ok");
    expect((await w.rows("SELECT count(*)::int AS n FROM books"))[0].n).toBe(8);
  });
});

describe("what the pages render", () => {
  it("shows Download only when the book allows it", async () => {
    loginAs(w.alice);
    expect(flattenTree(await reader(ids.open))).not.toContain("download=1");
    expect(flattenTree(await reader(ids.download))).toContain(`/api/books/${ids.download}/file?download=1`);
  });

  it("an uploaded book is framed from our own file route", async () => {
    loginAs(w.alice);
    const html = flattenTree(await reader(ids.open));
    expect(html).toContain(`/api/books/${ids.open}/file`);
    expect(html).toContain("book-frame");
  });

  it("a Drive book is framed only from the fixed preview address", async () => {
    loginAs(w.alice);
    const html = flattenTree(await reader(ids.drive));
    expect(html).toContain(`https://drive.google.com/file/d/${DRIVE_ID}/preview`);
    expect(html).toContain("Open in Google Drive");
    expect(html).not.toContain("/api/books/" + ids.drive + "/file\n");
  });

  it("the cover image has size, alt text and lazy loading", async () => {
    loginAs(w.alice);
    const tree = await books();
    const imgs: Record<string, unknown>[] = [];
    const walk = (n: unknown) => {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) return n.forEach(walk);
      const el = n as { type?: unknown; props?: Record<string, unknown> };
      if (el.type === "img" && el.props) imgs.push(el.props);
      if (el.props) walk(el.props.children);
    };
    walk(tree);
    const cover = imgs.find((p) => p.src === `/api/books/${ids.open}/cover`);
    expect(cover).toBeTruthy();
    expect(cover).toMatchObject({ alt: "OpenBook Alpha", loading: "lazy" });
    expect(cover!.width).toBeTruthy();
    expect(cover!.height).toBeTruthy();
    expect(imgs.find((p) => p.src === `/api/books/${ids.drive}/cover`)).toBeUndefined();
  });

  it("no storage key, creator, visibility or class ids reach the page", async () => {
    loginAs(w.alice);
    for (const html of [flattenTree(await books()), flattenTree(await reader(ids.open)), flattenTree(await reader(ids.classA)), flattenTree(await reader(ids.drive))]) {
      expect(html).not.toContain(KEY.slice(0, 20));
      expect(html).not.toMatch(/storage_key|storageKey|created_by|createdBy|classIds|visibility|Tess|tess@/);
    }
  });
});

describe("the menu", () => {
  it("shows Books for a student, a teacher and the admin, not for a visitor", async () => {
    for (const who of [w.alice, teacherId, w.adminId]) {
      loginAs(who);
      expect(flattenTree(await RootLayout({ children: null }))).toContain('"/books"'.replace(/"/g, ""));
    }
    logout();
    expect(flattenTree(await RootLayout({ children: null }))).not.toContain("/books");
  });
});
