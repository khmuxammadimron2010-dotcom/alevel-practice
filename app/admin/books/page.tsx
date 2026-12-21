import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { listClasses } from "@/lib/classes";
import { listSubjects } from "@/lib/admin/subjects";
import { canEditBook, listBooksAdmin, type BookRow } from "@/lib/books";
import { formatFileSize } from "@/lib/books-format";
import { BookRowActions } from "./BookRowActions";

type SearchParams = { q?: string; subject?: string };

/** "All students" / "Classes: 12A, 12B" / "Teachers only". */
function visibilityText(book: BookRow, classNames: Map<number, string>): string {
  if (book.visibility === "teachers") return "Teachers only";
  if (book.visibility === "classes") {
    const names = book.classIds.map((id) => classNames.get(id)).filter(Boolean);
    return `Classes: ${names.length > 0 ? names.join(", ") : "none"}`;
  }
  return "All students";
}

// Staff: every book the viewer may read, with filters. A teacher can change (edit / hide / delete / reorder) only the books they
// added; the Hakimov manages all of them. The actions check again on the server.
export default async function AdminBooksPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const staff = await requireStaff();
  const isAdmin = staff.role === "admin";
  const params = await searchParams;
  const q = (params.q ?? "").trim().slice(0, 100);
  const subjectId = Number(params.subject) > 0 ? Number(params.subject) : null;

  const viewer = { id: staff.id, role: staff.role as "teacher" | "admin" };
  const [books, subjects, classes] = await Promise.all([
    listBooksAdmin(viewer, { q: q || undefined, subjectId }),
    listSubjects(),
    listClasses(),
  ]);
  const classNames = new Map(classes.map((c) => [c.id, c.name]));

  return (
    <div>
      <p><Link href="/admin">← {isAdmin ? "Admin" : "Dashboard"}</Link></p>
      <h1>Books</h1>
      <div className="toolbar">
        <Link href="/admin/books/new" className="btn">Add a book</Link>
      </div>

      <div className="card section">
        {/* A plain GET form: no JavaScript needed. */}
        <form method="get" className="inline-form">
          <select name="subject" defaultValue={subjectId ? String(subjectId) : ""} aria-label="Subject">
            <option value="">All subjects</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
          <input type="text" name="q" defaultValue={q} placeholder="Search title or description" maxLength={100} />
          <button type="submit" className="btn btn-small">Filter</button>
        </form>
      </div>

      <div className="card section">
        <h2>{books.length} book{books.length === 1 ? "" : "s"}</h2>
        {books.length === 0 ? (
          <p className="muted">{q || subjectId ? "No books match these filters." : "No books yet. Add the first one."}</p>
        ) : (
          // Cards in columns (same look as the student shelf), not one long table row per book.
          <div className="books-grid bk-grid">
            {books.map((b) => {
              const editable = canEditBook(viewer, b);
              return (
                <article key={b.id} className="card book-card">
                  {b.hasCover ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/books/${b.id}/cover`} alt="" width={200} height={280} loading="lazy" />
                  ) : (
                    <div className="book-cover-ph" aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5z" />
                        <path d="M4 19a2 2 0 0 1 2-2h13" />
                      </svg>
                    </div>
                  )}
                  <div className="book-meta">
                    <h3>
                      {b.title}
                      {b.hidden && <span className="badge badge-in_progress">Hidden</span>}
                    </h3>
                    <p className="muted">
                      {b.subjectName ?? "No subject"}
                      {b.level ? ` · ${b.level === "both" ? "AS and A2" : b.level}` : ""}
                    </p>
                    <p className="muted">
                      <span className="badge">{b.source === "drive" ? "Drive" : "Uploaded"}</span>
                      {b.source === "upload" && b.fileSize ? ` ${formatFileSize(b.fileSize)}` : ""}
                    </p>
                    <p className="muted">
                      {visibilityText(b, classNames)} · Download: {b.allowDownload ? "yes" : "no"}
                    </p>
                    <p className="muted">
                      Added by {b.createdByName ?? "unknown"}
                      {b.createdBy === staff.id ? " (you)" : ""}
                    </p>
                    {editable ? (
                      <div className="bk-card-actions">
                        <Link href={`/admin/books/${b.id}/edit`} className="btn btn-small">Edit</Link>
                        <BookRowActions id={b.id} title={b.title} hidden={b.hidden} />
                      </div>
                    ) : (
                      <span className="muted">View only</span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
