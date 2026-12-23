import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { getTeacherHome } from "@/lib/admin/teachers";
import { getCheckingSummary, listMySubjects } from "@/lib/admin/checking";
import { teachersMarkEverything } from "@/lib/teacher-checking";
import { formatClock } from "@/lib/admin/dashboard";
import { AdmIcon } from "./AdminIcons";
import { todayLabel } from "./today-label";
import { ShapeStage } from "@/components/wow/ShapeStage";
import { Welcome } from "@/components/wow/Welcome";
import { SHOWCASE } from "@/lib/wow/shapes";

// A teacher's own dashboard (the same address as the Hakimov's, /admin): how many classes and students there are, how
// many tests of their subjects wait to be checked (or, with automatic marking, how many answers wait for review), and
// links to the classes and the question tools.
// Every approved teacher sees every class and every student.
// It checks who is calling by itself (requireStaff), not only through the page that shows it.
export async function TeacherHome() {
  const user = await requireStaff();
  const checking = teachersMarkEverything();
  const [home, summary, subjects] = await Promise.all([
    getTeacherHome(),
    checking ? getCheckingSummary(user.id) : null,
    checking ? listMySubjects(user.id) : null,
  ]);
  // The one marking number and list this dashboard points to.
  const waiting = summary ? summary.waiting : home.needsReview;
  const waitingHref = summary ? "/admin/check" : "/admin/review";

  return (
    <div className="adm-page">
      <Welcome name={user.name.trim().split(/\s+/)[0] || user.name} />
      <header className="adm-hero">
        <div className="adm-hero-text">
          <p className="adm-eyebrow">{todayLabel()}</p>
          <h1>Teacher dashboard</h1>
          <p className="adm-hero-line">Welcome back. Here are your classes, your students and the marking waiting for you.</p>
          <p className="muted adm-hero-meta">Signed in as {user.email}</p>
        </div>
        <ShapeStage shapes={SHOWCASE} dots={1100} zoom={0.84} className="wow-stage wow-stage-dash" />
        {/* Rendered on the server, so the time moves every time AutoRefresh re-reads the page. */}
        <p className="muted dashboard-updated adm-updated">Last updated {formatClock(new Date())} (refreshes every 10 seconds)</p>
      </header>

      {subjects && subjects.length === 0 && (
        <p className="notice-amber adm-alert" role="status">Ask the school office to choose your subjects.</p>
      )}
      {subjects && subjects.length > 0 && (
        <section className="card adm-card adm-block">
          <h2 className="adm-h2">Tests to check</h2>
          <p>{waiting === 0 ? "Nothing is waiting for you." : `${waiting} finished test${waiting === 1 ? " is" : "s are"} waiting to be checked.`}</p>
          <p className="muted">Your subjects: {subjects.map((s) => s.name).join(", ")}</p>
          <p><Link href="/admin/check" className="btn">Open the tests to check</Link></p>
        </section>
      )}

      {!summary && home.needsReview > 0 && (
        <p className="notice-amber adm-alert" role="status">
          <Link href="/admin/review">
            {home.needsReview} answer{home.needsReview === 1 ? "" : "s"} need{home.needsReview === 1 ? "s" : ""} review →
          </Link>
        </p>
      )}

      {home.classes.length === 0 ? (
        <div className="card section">
          <h2>No classes yet</h2>
          <p className="muted">There are no classes yet. The school office creates them.</p>
        </div>
      ) : (
        <>
          <div className="adm-stats adm-stats-hero">
            <div className="card adm-stat adm-stat-card">
              <span className="adm-stat-icon"><AdmIcon name="classes" /></span>
              <div className="adm-stat-body">
                <div className="adm-stat-number">{home.classes.length}</div>
                <div className="adm-stat-label muted">class{home.classes.length === 1 ? "" : "es"}</div>
              </div>
            </div>
            <div className="card adm-stat adm-stat-card">
              <span className="adm-stat-icon"><AdmIcon name="students" /></span>
              <div className="adm-stat-body">
                <div className="adm-stat-number">{home.students}</div>
                <div className="adm-stat-label muted">student{home.students === 1 ? "" : "s"}</div>
              </div>
            </div>
            <Link href={waitingHref} className="card adm-stat adm-stat-card adm-link">
              <span className="adm-stat-icon"><AdmIcon name="review" /></span>
              <span className="adm-stat-body">
                <span className="adm-stat-number">{waiting}</span>
                <span className="adm-stat-label muted">{summary ? "test" : "answer"}{waiting === 1 ? "" : "s"} to {summary ? "check" : "review"} →</span>
              </span>
            </Link>
          </div>

          <section className="card adm-card adm-block">
            <h2 className="adm-h2">Your classes</h2>
            <table className="table adm-table">
              <thead>
                <tr><th>Class</th><th>Students</th><th>Results</th></tr>
              </thead>
              <tbody>
                {home.classes.map((c) => (
                  <tr key={c.id}>
                    <td>{c.name}</td>
                    <td>{c.students}</td>
                    <td><Link href={`/admin/classes/${c.id}`}>Results &amp; chart →</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}

      <h2 className="adm-h2 adm-quick-title">Quick links</h2>
      <div className="adm-links">
        <Link href="/admin/students" className="card adm-link">
          <span className="adm-stat-icon"><AdmIcon name="students" /></span>
          <span className="adm-link-body">
            <span className="adm-stat-number">{home.students}</span>
            <span className="adm-stat-label muted">your students (see all →)</span>
          </span>
        </Link>
        <Link href={waitingHref} className="card adm-link">
          <span className="adm-stat-icon"><AdmIcon name="review" /></span>
          <span className="adm-link-body">
            <span className="adm-stat-number">{waiting}</span>
            <span className="adm-stat-label muted">{summary ? "tests to check →" : "review list →"}</span>
          </span>
        </Link>
        <Link href="/admin/questions" className="card adm-link">
          <span className="adm-stat-icon"><AdmIcon name="questions" /></span>
          <span className="adm-link-body">
            <span className="adm-stat-label adm-link-solo">questions (add / edit / upload →)</span>
          </span>
        </Link>
        <Link href="/admin/books" className="card adm-link">
          <span className="adm-stat-icon"><AdmIcon name="subjects" /></span>
          <span className="adm-link-body">
            <span className="adm-stat-label adm-link-solo">books (add / manage →)</span>
          </span>
        </Link>
      </div>
    </div>
  );
}
