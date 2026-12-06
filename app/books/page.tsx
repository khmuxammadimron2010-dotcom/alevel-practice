import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { listBooksFor, type BookCard, type BookLevel } from "@/lib/books";
import { formatFileSize } from "@/lib/books-format";
import { listBookSubjects } from "@/lib/books-subjects";

export const metadata = { title: "Books" };

const levelText = (level: BookLevel) => (level === "both" ? "AS & A2" : level);

// The book shelf: any logged-in person (student, teacher or the Main Admin). The server shows only the books this person
// may see; a plain GET form (no JavaScript) searches and filters. Three queries at most: the user, the books, the subjects.
export default async function BooksPage({ searchParams }: { searchParams: Promise<{ q?: string | string[]; subject?: string | string[] }> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const q = first(sp.q).trim().slice(0, 100);
  const subjectRaw = first(sp.subject);
  const subjectId = /^\d{1,9}$/.test(subjectRaw) ? Number(subjectRaw) : null;

  const viewer = { id: user.id, role: user.role, classId: user.classId };
  const [books, subjects] = await Promise.all([listBooksFor(viewer, { q, subjectId }), listBookSubjects(viewer)]);

  // Group by subject, keeping the server's order; books without a subject go last under "Other".
  const groups = new Map<string, BookCard[]>();
  for (const b of books) {
    const key = b.subjectName ?? "Other";
    groups.set(key, [...(groups.get(key) ?? []), b]);
  }
  const names = [...groups.keys()].filter((n) => n !== "Other");
  if (groups.has("Other")) names.push("Other");
  const filtered = q !== "" || subjectId !== null;

  return (
    <div className="books-page">
      <h1>Books</h1>
      <form method="get" action="/books" className="card section books-toolbar">
        <label>
          Search
          <input type="search" name="q" defaultValue={q} maxLength={100} placeholder="Title or description" />
        </label>
        <label>
          Subject
          <select name="subject" defaultValue={subjectId === null ? "" : String(subjectId)}>
            <option value="">All subjects</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="btn">Search</button>
        {filtered && (
          <Link href="/books" className="btn btn-ghost">
            Clear
          </Link>
        )}
      </form>

      {books.length === 0 ? (
        <div className="card section">
          <p className="muted">{filtered ? "No books match your search." : "No books have been shared with you yet."}</p>
        </div>
      ) : (
        names.map((name) => (
          <section key={name} className="section">
            <h2>{name}</h2>
            <div className="books-grid">
              {(groups.get(name) ?? []).map((b) => (
                <article key={b.id} className="card book-card">
                  {b.hasCover ? (
                    <img src={`/api/books/${b.id}/cover`} alt={b.title} width={200} height={280} loading="lazy" />
                  ) : (
                    <div className="book-cover-ph" aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5z" />
                        <path d="M4 19a2 2 0 0 1 2-2h13" />
                      </svg>
                    </div>
                  )}
                  <div className="book-meta">
                    <h3>{b.title}</h3>
                    <p className="muted">
                      {b.subjectName ?? "Other"}
                      {b.level ? <span className="badge">{levelText(b.level)}</span> : null}
                      {b.source === "drive" ? <span className="badge">Google Drive</span> : null}
                      {b.source === "upload" && b.fileSize !== null ? ` · ${formatFileSize(b.fileSize)}` : ""}
                    </p>
                    {b.description !== "" && <p className="book-desc">{b.description}</p>}
                    <Link href={`/books/${b.id}`} className="btn btn-small">
                      Read
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
