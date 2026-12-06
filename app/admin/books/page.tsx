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
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr><th>Cover</th><th>Title</th><th>Subject / level</th><th>Source</th><th>Who can see it</th><th>Download</th><th>Added by</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {books.map((b) => {
                  const editable = canEditBook(viewer, b);
                  return (
                    <tr key={b.id}>
                      <td>
                        {b.hasCover ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={`/api/books/${b.id}/cover`} alt="" width={48} height={64} loading="lazy" className="bk-thumb" />
                        ) : (
                          <span className="bk-thumb bk-thumb-empty" aria-hidden="true" />
                        )}
                      </td>
                      <td>
                        {b.title}
                        {b.hidden && <span className="badge badge-in_progress">Hidden</span>}
                      </td>
                      <td>{b.subjectName ?? <span className="muted">No subject</span>}{b.level ? ` · ${b.level === "both" ? "AS and A2" : b.level}` : ""}</td>
                      <td>
                        <span className="badge">{b.source === "drive" ? "Drive" : "Uploaded"}</span>
                        {b.source === "upload" && b.fileSize ? <span className="muted"> {formatFileSize(b.fileSize)}</span> : null}
                      </td>
                      <td>{visibilityText(b, classNames)}</td>
                      <td>{b.allowDownload ? "Yes" : "No"}</td>
                      <td>{b.createdByName ?? <span className="muted">Unknown</span>}{b.createdBy === staff.id ? " (you)" : ""}</td>
                      <td>
                        {editable ? (
                          <div className="bk-actions-cell">
                            <Link href={`/admin/books/${b.id}/edit`}>Edit</Link>
                            <BookRowActions id={b.id} title={b.title} hidden={b.hidden} />
                          </div>
                        ) : (
                          <span className="muted">View only</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
