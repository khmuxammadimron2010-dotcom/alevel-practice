import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { listClasses } from "@/lib/classes";
import { listSubjects } from "@/lib/admin/subjects";
import { canEditBook, listBooksAdmin } from "@/lib/books";
import { storageConfigured } from "@/lib/storage";
import { BookForm } from "../../BookForm";

// Staff: edit one book. The Hakimov can edit any book; a teacher only the books they added (someone else's book is "not found").
export default async function EditBookPage({ params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff();
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id < 1) notFound();

  const viewer = { id: staff.id, role: staff.role as "teacher" | "admin" };
  const [[book], subjects, classes] = await Promise.all([listBooksAdmin(viewer, { id }), listSubjects(), listClasses()]);
  if (!book || !canEditBook(viewer, book)) notFound();

  return (
    <div>
      <p><Link href="/admin/books">← Books</Link></p>
      <h1>Edit book</h1>
      <p className="muted">Added by {book.createdByName ?? "unknown"}</p>
      <div className="card">
        <BookForm
          bookId={id}
          subjects={subjects}
          classes={classes}
          storageConfigured={storageConfigured()}
          initial={{
            title: book.title,
            subjectId: book.subjectId,
            level: book.level,
            description: book.description,
            source: book.source,
            driveFileId: book.driveFileId,
            fileSize: book.fileSize,
            visibility: book.visibility,
            classIds: book.classIds,
            allowDownload: book.allowDownload,
            hidden: book.hidden,
          }}
        />
      </div>
    </div>
  );
}
