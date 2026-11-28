import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { listClassesWithCounts } from "@/lib/admin/classes";
import { STUDENT_ATTEMPTS_PAGE_SIZE, getStudentInfo, listStudentAttempts } from "@/lib/admin/student-detail";
import { getMyProgress } from "@/lib/student/progress";
import { formatDate } from "@/lib/format";
import { ProgressChart } from "@/components/ProgressChart";
import { Pager } from "../../Pager";
import { MoveClassForm } from "./MoveClassForm";

const STATUS_TEXT = { in_progress: "In progress", queued: "Waiting to be marked", marking: "Being marked", done: "Done" } as const;

// Teacher: one student. Their progress chart (the very same chart and numbers the student sees),
// their attempts, and the "move to another class" control.
export default async function StudentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ page?: string }> }) {
  const staff = await requireStaff();
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id < 1) notFound();
  const page = Math.max(1, Number((await searchParams).page) || 1);

  // The student first: an id that is not a student is "not found", and nothing else is looked up for it.
  const student = await getStudentInfo(id);
  if (!student) notFound();
  const [classes, progress, attempts] = await Promise.all([
    listClassesWithCounts(),
    getMyProgress(id),
    listStudentAttempts(id, page),
  ]);
  const pages = Math.max(1, Math.ceil(attempts.total / STUDENT_ATTEMPTS_PAGE_SIZE));

  return (
    <div>
      <p>
        <Link href="/admin/students">← Students</Link>
        {student.classId && <> · <Link href={`/admin/classes/${student.classId}`}>{student.className} results</Link></>}
      </p>
      <h1>{student.name}</h1>
      <p className="muted">{student.email} · registered {formatDate(student.createdAt)}</p>
      <div className="toolbar">
        <a href={`/admin/students/${student.id}/export`} className="btn btn-small btn-ghost" download>Download attempts (CSV)</a>
      </div>

      <div className="card section">
        <h2>Class</h2>
        {staff.role === "admin" ? (
          <>
            <p className="muted">Now in: {student.className ?? "no class"}. Moving a student keeps all their tests and marks; the class pages update at once.</p>
            <MoveClassForm studentId={student.id} classId={student.classId} classes={classes.map((c) => ({ id: c.id, name: c.name }))} />
          </>
        ) : (
          // Only the Main Admin moves students between classes.
          <p className="muted">In: {student.className ?? "no class"}.</p>
        )}
      </div>

      <ProgressChart
        title={`${student.name}'s progress`}
        idPrefix="student"
        emptyText="This student has no finished tests yet."
        points={progress.points}
        averages={[
          { title: "Average per subject", rows: progress.bySubject },
          { title: "Average per topic", rows: progress.byTopic },
        ]}
      />

      <div className="card section">
        <h2>Attempts ({attempts.total})</h2>
        {attempts.rows.length === 0 ? (
          <p className="muted">No attempts yet.</p>
        ) : (
          <table className="table">
            <thead>
              <tr><th>Started</th><th>Test</th><th>Status</th><th>Score</th><th>Needs review</th><th></th></tr>
            </thead>
            <tbody>
              {attempts.rows.map((a) => (
                <tr key={a.id}>
                  <td>{formatDate(a.startedAt)}</td>
                  <td>{a.subject}{a.topic ? ` - ${a.topic}` : ""} ({a.level ?? "AS + A2"})</td>
                  <td><span className={`badge badge-${a.status}`}>{STATUS_TEXT[a.status]}</span></td>
                  <td>
                    {a.status === "done" && a.totalMark !== null && a.maxTotal
                      ? `${a.totalMark} / ${a.maxTotal} (${Math.round((100 * a.totalMark) / a.maxTotal)}%)`
                      : <span className="muted">–</span>}
                  </td>
                  <td>{a.needsReview > 0 ? a.needsReview : <span className="muted">0</span>}</td>
                  <td><Link href={`/admin/attempts/${a.id}`}>Open →</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Pager page={page} pages={pages} href={(p) => `/admin/students/${student.id}?page=${p}`} />
      </div>
    </div>
  );
}
