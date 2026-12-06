import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { Avatar } from "@/components/Avatar";
import { avatarPropsFor } from "@/lib/avatars-view";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { getClassResults } from "@/lib/admin/class-results";
import { parseStudentSort, sortStudents, type StudentSort } from "@/lib/class-progress";
import { formatDate } from "@/lib/format";
import { ClassChart } from "@/components/ClassChart";

type SearchParams = { sort?: string; dir?: string };

// A header cell that sorts the table when clicked (a plain link: no JavaScript needed).
function SortHeader({ label, column, current, dir, classId }: { label: string; column: StudentSort; current: StudentSort; dir: string; classId: number }) {
  const active = current === column;
  const next = active ? (dir === "asc" ? "desc" : "asc") : column === "name" ? "asc" : "desc";
  return (
    <th>
      <Link href={`/admin/classes/${classId}?sort=${column}&dir=${next}`}>
        {label}
        {active ? (dir === "asc" ? " ▲" : " ▼") : ""}
      </Link>
    </th>
  );
}

// Teacher: how one class is doing. The MAIN CLASS CHART, then a table of every student.
// Three queries in total (class, its students, all its finished tests); sorting happens in memory.
export default async function ClassResultsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SearchParams> }) {
  const staff = await requireStaff();
  const classId = Number((await params).id);
  if (!Number.isInteger(classId) || classId < 1) notFound();

  const [result, settings] = await Promise.all([getClassResults(classId), getEffectiveSiteSettings()]);
  if (!result) notFound();
  const { progress } = result;

  const query = await searchParams;
  const { sort, dir } = parseStudentSort(query.sort, query.dir);
  const students = sortStudents(progress.students, sort, dir);

  return (
    <div>
      <p><Link href="/admin/classes">← Classes</Link></p>
      <h1>{result.name}</h1>

      {/* Downloads and the printable report (staff only; the CSV is a plain link to a read-only route). */}
      <div className="toolbar">
        <a href={`/admin/classes/${classId}/export`} className="btn btn-small btn-ghost" download>Download results (CSV)</a>
        <Link href={`/admin/classes/${classId}/print`} className="btn btn-small btn-ghost">Printable report</Link>
      </div>

      <div className="stats">
        <div className="card stat">
          <div className="stat-number">{progress.students.length}</div>
          <div className="muted">student{progress.students.length === 1 ? "" : "s"}</div>
        </div>
        <div className="card stat">
          <div className="stat-number">{progress.testsFinished}</div>
          <div className="muted">finished tests</div>
        </div>
        <div className="card stat">
          <div className="stat-number">{progress.averagePercent === null ? "–" : `${progress.averagePercent}%`}</div>
          <div className="muted">class average{progress.provisional ? " (provisional)" : ""}</div>
        </div>
      </div>

      <ClassChart title="Class progress" points={progress.points} students={progress.students} averagePercent={progress.averagePercent} />

      <div className="card section">
        <h2>Students</h2>
        <p className="muted">Only finished tests count. &quot;Provisional&quot; means some answer is still waiting for your check.</p>
        {students.length === 0 ? (
          <p className="muted">No students are in this class yet.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <SortHeader label="Name" column="name" current={sort} dir={dir} classId={classId} />
                <th>Tests finished</th>
                <SortHeader label="Average" column="average" current={sort} dir={dir} classId={classId} />
                <th>Latest score</th>
                <SortHeader label="Last activity" column="activity" current={sort} dir={dir} classId={classId} />
                <th>Needs review</th>
              </tr>
            </thead>
            <tbody>
              {students.map((s) => (
                <tr key={s.id}>
                  <td>
                    <span className="person">
                      <Avatar {...avatarPropsFor(staff, { id: s.id, name: s.name, role: "student", avatarVersion: s.avatarVersion ?? null }, settings)} size="sm" />
                      <Link href={`/admin/students/${s.id}`}>{s.name}</Link>
                    </span>
                  </td>
                  <td>{s.testsFinished}</td>
                  <td>
                    {s.averagePercent === null ? <span className="muted">–</span> : `${s.averagePercent}%`}
                    {s.provisional && <span className="muted"> provisional</span>}
                  </td>
                  <td>{s.latestPercent === null ? <span className="muted">–</span> : `${s.latestPercent}%`}</td>
                  <td>{s.lastActivity ? formatDate(s.lastActivity) : <span className="muted">never</span>}</td>
                  <td>{s.needsReview > 0 ? <Link href={`/admin/review?class=${classId}`}>{s.needsReview}</Link> : <span className="muted">0</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
