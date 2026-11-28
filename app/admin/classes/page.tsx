import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { listClassesWithCounts } from "@/lib/admin/classes";
import { AddClassForm, ClassRow } from "./ClassForms";

// Main Admin: create and rename the classes students will tick when they register.
// A teacher sees every class, read-only (they cannot create or rename classes).
export default async function ClassesPage() {
  const staff = await requireStaff();
  const isAdmin = staff.role === "admin";
  const classes = await listClassesWithCounts();

  return (
    <div>
      <p><Link href="/admin">← {isAdmin ? "Admin" : "Dashboard"}</Link></p>
      <h1>Classes</h1>
      <p className="muted">
        {isAdmin
          ? "Students tick one of these classes when they register. Open a class to see how it is doing."
          : "Open a class to see how it is doing."}
      </p>

      {isAdmin && (
        <div className="card section">
          <h2>Add a class</h2>
          <AddClassForm />
        </div>
      )}

      <div className="card section">
        <h2>{isAdmin ? "Your classes" : "All classes"}</h2>
        {classes.length === 0 ? (
          <p className="muted">
            {isAdmin ? "No classes yet. Add your first one above, then students can register." : "No classes yet. The Main Admin creates them."}
          </p>
        ) : (
          <table className="table">
            <thead>
              <tr><th>Class</th><th>Students</th><th>Results</th></tr>
            </thead>
            <tbody>
              {classes.map((c) =>
                isAdmin ? (
                  <ClassRow key={c.id} id={c.id} name={c.name} students={c.students} />
                ) : (
                  <tr key={c.id}>
                    <td>{c.name}</td>
                    <td>{c.students}</td>
                    <td><Link href={`/admin/classes/${c.id}`}>Results →</Link></td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
