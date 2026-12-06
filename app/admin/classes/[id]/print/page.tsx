import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { getClassResults } from "@/lib/admin/class-results";
import { sortStudents } from "@/lib/class-progress";
import { formatDate } from "@/lib/format";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { ClassChart } from "@/components/ClassChart";
import { PrintButton } from "./PrintButton";

export const metadata = { title: "Class report" };

// Staff only: a print-friendly report of one class (class average, the chart, a table of every student).
// The numbers come from getClassResults, the very same function the class page uses, so paper and screen always agree.
// The look on paper comes from the "@media print" part of app/globals.css (header, footer and buttons are hidden,
// colours are the light palette whichever theme is on screen).
export default async function ClassPrintPage({ params }: { params: Promise<{ id: string }> }) {
  await requireStaff();
  const classId = Number((await params).id);
  if (!Number.isInteger(classId) || classId < 1) notFound();

  const schoolName = (await getEffectiveSiteSettings()).schoolName; // from /admin/personalize
  const result = await getClassResults(classId);
  if (!result) notFound();
  const { progress } = result;
  const students = sortStudents(progress.students, "name", "asc");

  return (
    <div className="print-report">
      <p className="no-print">
        <Link href={`/admin/classes/${classId}`}>← Back to the class page</Link>
      </p>
      <div className="toolbar no-print">
        <PrintButton />
        <span className="muted">Tip: choose &quot;Save as PDF&quot; in the print window to keep a copy.</span>
      </div>

      <p className="print-kicker">{schoolName} · Class report</p>
      <h1>{result.name}</h1>
      <p className="muted">Made on {formatDate(new Date())}. Only finished tests count.</p>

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

      <ClassChart title="Class progress" points={progress.points} students={progress.students} averagePercent={progress.averagePercent} idPrefix="print" />

      <div className="card section">
        <h2>Students</h2>
        {students.length === 0 ? (
          <p className="muted">No students are in this class yet.</p>
        ) : (
          <table className="table">
            <thead>
              <tr><th>Name</th><th>Tests finished</th><th>Average</th><th>Latest score</th><th>Last activity</th></tr>
            </thead>
            <tbody>
              {students.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td>{s.testsFinished}</td>
                  <td>
                    {s.averagePercent === null ? <span className="muted">–</span> : `${s.averagePercent}%`}
                    {s.provisional && <span className="muted"> provisional</span>}
                  </td>
                  <td>{s.latestPercent === null ? <span className="muted">–</span> : `${s.latestPercent}%`}</td>
                  <td>{s.lastActivity ? formatDate(s.lastActivity) : <span className="muted">never</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted">&quot;Provisional&quot; means some mark is still waiting for a teacher&apos;s check and may change.</p>
      </div>
    </div>
  );
}
