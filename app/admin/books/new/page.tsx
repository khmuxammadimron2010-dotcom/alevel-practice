import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { listClasses } from "@/lib/classes";
import { listSubjects } from "@/lib/admin/subjects";
import { storageConfigured } from "@/lib/storage";
import { BookForm } from "../BookForm";

// Staff: add one book. Only a yes / no about file storage goes to the form, never a storage setting.
export default async function NewBookPage() {
  await requireStaff();
  const [subjects, classes] = await Promise.all([listSubjects(), listClasses()]);

  return (
    <div>
      <p><Link href="/admin/books">← Books</Link></p>
      <h1>Add a book</h1>
      <div className="card">
        <BookForm subjects={subjects} classes={classes} storageConfigured={storageConfigured()} />
      </div>
    </div>
  );
}
