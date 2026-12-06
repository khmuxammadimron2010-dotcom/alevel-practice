import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { getBookFor } from "@/lib/books";
import { getBookReaderSource } from "@/lib/books-reader";

export const metadata = { title: "Book" };

// The reader. A book this person may not see (hidden, another class, teachers only) answers exactly like a missing one.
export default async function BookReaderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id: raw } = await params;
  if (!/^\d{1,9}$/.test(raw)) notFound();
  const id = Number(raw);

  const viewer = { id: user.id, role: user.role, classId: user.classId };
  const [book, source] = await Promise.all([getBookFor(viewer, id), getBookReaderSource(viewer, id)]);
  if (!book || !source) notFound();

  const level = book.level === "both" ? "AS & A2" : book.level;

  return (
    <div className="books-page">
      <div className="book-reader-head">
        <Link href="/books">&larr; Back to books</Link>
        <h1>{book.title}</h1>
        <p className="muted">
          {book.subjectName ?? "Other"}
          {level ? ` · ${level}` : ""}
        </p>
        {book.allowDownload && source.kind === "upload" && (
          <a className="btn btn-small" href={`/api/books/${book.id}/file?download=1`}>
            Download
          </a>
        )}
        {book.allowDownload && source.kind === "drive" && (
          <a className="btn btn-small" href={source.viewUrl} target="_blank" rel="noopener noreferrer">
            Open in Google Drive
          </a>
        )}
      </div>

      {source.kind === "upload" ? (
        <iframe className="book-frame" src={`/api/books/${book.id}/file`} title={book.title} loading="lazy" />
      ) : (
        <iframe className="book-frame" src={source.previewUrl} title={book.title} loading="lazy" referrerPolicy="no-referrer" allow="" />
      )}

      {source.kind === "upload" && (
        <p className="muted">
          If the book does not show on your phone,{" "}
          <a href={`/api/books/${book.id}/file`} target="_blank" rel="noopener noreferrer">
            open it in a new tab
          </a>
          .
        </p>
      )}
    </div>
  );
}
