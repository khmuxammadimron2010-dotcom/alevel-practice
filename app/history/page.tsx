import Link from "next/link";
import { requireStudent } from "@/lib/auth";
import { listMyAttempts, type AttemptListRow } from "@/lib/student/attempts";
import { teachersMarkEverything } from "@/lib/teacher-checking";

export const metadata = { title: "My tests" };

// Student: all my tests, newest first. Opens the test (if unfinished) or its results.
function scoreText(a: AttemptListRow): string {
  if (a.status === "done" && a.totalMark !== null && a.maxTotal) {
    return `${a.totalMark} / ${a.maxTotal} (${Math.round((100 * a.totalMark) / a.maxTotal)}%)`;
  }
  return "-";
}

// Colour band of a finished score. Meaning only: green = good, red = low, plain violet in between.
function scoreClass(a: AttemptListRow): string {
  if (a.status !== "done" || a.totalMark === null || !a.maxTotal) return "stu-score-none";
  const pct = (100 * a.totalMark) / a.maxTotal;
  return pct >= 70 ? "result-good" : pct >= 40 ? "stu-score-mid" : "result-bad";
}

function statusText(status: AttemptListRow["status"]): string {
  if (status === "in_progress") return "Not finished";
  if (status === "done") return "Marked";
  return teachersMarkEverything() ? "Waiting for your teacher" : "Marking in progress";
}

export default async function HistoryPage() {
  const user = await requireStudent();
  const attempts = await listMyAttempts(user.id);

  return (
    <div className="stu-page">
      <p><Link href="/dashboard" className="stu-back">← My tests</Link></p>
      <h1>My tests</h1>
      <div className="card section stu-card">
        {attempts.length === 0 ? (
          <div className="stu-empty">
            <svg viewBox="0 0 48 48" className="stu-empty-art" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="10" y="6" width="28" height="36" rx="4" /><path d="M17 16h14M17 24h14M17 32h8" />
            </svg>
            <p className="muted">You have not started a test yet. Pick a subject on the home page.</p>
          </div>
        ) : (
          <table className="table stu-history">
            <thead>
              <tr><th>Date</th><th>Test</th><th>Score</th><th>Status</th><th></th></tr>
            </thead>
            <tbody>
              {attempts.map((a) => (
                <tr key={a.id}>
                  <td>{a.startedAt.toISOString().slice(0, 10)}</td>
                  <td>
                    {a.subject}
                    {a.topic ? ` - ${a.topic}` : ""} <span className="muted">({a.level ?? "AS + A2"})</span>
                  </td>
                  <td><span className={`stu-score ${scoreClass(a)}`}>{scoreText(a)}</span></td>
                  <td><span className={`badge badge-${a.status}`}>{statusText(a.status)}</span></td>
                  <td>
                    {a.status === "in_progress" ? (
                      <Link href={`/test/${a.id}`} className="stu-row-link">Continue</Link>
                    ) : (
                      <Link href={`/test/${a.id}/results`} className="stu-row-link">View</Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {attempts.length === 100 && <p className="muted">Showing your 100 most recent tests.</p>}
      </div>
    </div>
  );
}
