import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { listClassesWithCounts } from "@/lib/admin/classes";
import { AddClassForm, ClassRow } from "./ClassForms";

// Admin: create the classes students will tick when they register.
export default async function ClassesPage() {
  await requireAdmin();
  const classes = await listClassesWithCounts();

  return (
    <div>
      <p><Link href="/admin">← Admin</Link></p>
      <h1>Classes</h1>
      <p className="muted">Students tick one of these classes when they register.</p>

      <div className="card section">
        <h2>Add a class</h2>
        <AddClassForm />
      </div>

      <div className="card section">
        <h2>Your classes</h2>
        {classes.length === 0 ? (
          <p className="muted">No classes yet. Add your first one above, then students can register.</p>
        ) : (
          <table className="table">
            <thead>
              <tr><th>Class</th><th>Students</th></tr>
            </thead>
            <tbody>
              {classes.map((c) => (
                <ClassRow key={c.id} id={c.id} name={c.name} students={c.students} />
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
