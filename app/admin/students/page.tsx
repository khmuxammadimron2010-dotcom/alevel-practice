import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { Avatar } from "@/components/Avatar";
import { avatarPropsFor } from "@/lib/avatars-view";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { listClassesWithCounts } from "@/lib/admin/classes";
import { STUDENTS_PAGE_SIZE, listStudents } from "@/lib/admin/students";
import { Pager } from "../Pager";
import { ResetPasswordButton } from "./ResetPasswordButton";

type SearchParams = { class?: string; q?: string; page?: string };

// Admin: every registered student, with a class filter and a name/email search,
// their tests finished and average score. Each name opens the student's own page (chart + attempts).
export default async function StudentsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const staff = await requireStaff(); // the Hakimov and every approved teacher see every student
  const params = await searchParams;

  const classId = Number(params.class) > 0 ? Number(params.class) : undefined;
  const search = (params.q ?? "").trim().slice(0, 100) || undefined;
  const page = Math.max(1, Number(params.page) || 1);

  // Two quick queries in total (classes for the dropdown + one page of students).
  const [classes, { rows, total }, settings] = await Promise.all([
    listClassesWithCounts(),
    listStudents({ classId, search, page }),
    getEffectiveSiteSettings(), // cached in memory: no query
  ]);
  const pages = Math.max(1, Math.ceil(total / STUDENTS_PAGE_SIZE));

  // Previous / next links keep the current filters.
  const pageHref = (p: number) => {
    const qs = new URLSearchParams();
    if (classId) qs.set("class", String(classId));
    if (search) qs.set("q", search);
    qs.set("page", String(p));
    return `/admin/students?${qs.toString()}`;
  };

  return (
    <div>
      <p><Link href="/admin">← Admin</Link></p>
      <h1>Students</h1>

      <div className="card section">
        {/* A plain GET form: no JavaScript needed. */}
        <form method="get" className="inline-form">
          <select name="class" defaultValue={classId ? String(classId) : ""} aria-label="Class">
            <option value="">All classes</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>{c.name} ({c.students})</option>
            ))}
          </select>
          <input type="text" name="q" defaultValue={search ?? ""} placeholder="Search name or email" maxLength={100} />
          <button type="submit" className="btn btn-small">Filter</button>
        </form>
      </div>

      <div className="card section">
        <h2>{total} student{total === 1 ? "" : "s"}</h2>
        {rows.length === 0 ? (
          <p className="muted">
            {total === 0 && !classId && !search
              ? "No students have registered yet. Share the class code so they can register."
              : "No students match these filters."}
          </p>
        ) : (
          <table className="table">
            <thead>
              <tr><th>Name</th><th>Email</th><th>Class</th><th>Tests finished</th><th>Average</th><th>Registered</th>{staff.role === "admin" && <th>Password</th>}</tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id}>
                  {/* The name opens the student's page: progress chart, attempts, move to another class. */}
                  <td>
                    <span className="person">
                      <Avatar {...avatarPropsFor(staff, { id: s.id, name: s.name, role: "student", avatarVersion: s.avatarVersion }, settings)} size="sm" />
                      <Link href={`/admin/students/${s.id}`}>{s.name}</Link>
                    </span>
                  </td>
                  <td>{s.email}</td>
                  <td>{s.className ?? <span className="muted">none</span>}</td>
                  {/* Finished ('done') tests only. */}
                  <td>{s.testsFinished}</td>
                  <td>{s.averagePercent === null ? <span className="muted">–</span> : `${s.averagePercent}%`}</td>
                  <td>{s.createdAt.toISOString().slice(0, 10)}</td>
                  {/* The Hakimov's reset button (the action itself calls requireAdmin again; teachers do not get it). */}
                  {staff.role === "admin" && <td><ResetPasswordButton studentId={s.id} name={s.name} /></td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Pager page={page} pages={pages} href={pageHref} />
      </div>
    </div>
  );
}
