import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { getTeacherHome } from "@/lib/admin/teachers";
import { formatClock } from "@/lib/admin/dashboard";
import { AdmIcon } from "./AdminIcons";
import { todayLabel } from "./today-label";

// A teacher's own dashboard (the same address as the Main Admin's, /admin, but only THEIR classes): how many classes and
// students they have, how many answers wait for their review, and links to their classes and the question tools.
// Every approved teacher sees every class and every student.
// It checks who is calling by itself (requireStaff), not only through the page that shows it.
export async function TeacherHome() {
  const user = await requireStaff();
  const home = await getTeacherHome();

  return (
    <div className="adm-page">
      <header className="adm-hero">
        <div className="adm-hero-text">
          <p className="adm-eyebrow">{todayLabel()}</p>
          <h1>Teacher dashboard</h1>
          <p className="adm-hero-line">Welcome back. Here are your classes, your students and the marking waiting for you.</p>
          <p className="muted adm-hero-meta">Signed in as {user.email}</p>
        </div>
        {/* Rendered on the server, so the time moves every time AutoRefresh re-reads the page. */}
        <p className="muted dashboard-updated adm-updated">Last updated {formatClock(new Date())} (refreshes every 10 seconds)</p>
      </header>

      {home.needsReview > 0 && (
        <p className="notice-amber adm-alert" role="status">
          <Link href="/admin/review">
            {home.needsReview} answer{home.needsReview === 1 ? "" : "s"} need{home.needsReview === 1 ? "s" : ""} review →
          </Link>
        </p>
      )}

      {home.classes.length === 0 ? (
        <div className="card section">
          <h2>No classes yet</h2>
          <p className="muted">There are no classes yet. The Main Admin creates them.</p>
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
            <Link href="/admin/review" className="card adm-stat adm-stat-card adm-link">
              <span className="adm-stat-icon"><AdmIcon name="review" /></span>
              <span className="adm-stat-body">
                <span className="adm-stat-number">{home.needsReview}</span>
                <span className="adm-stat-label muted">answer{home.needsReview === 1 ? "" : "s"} to review →</span>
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
        <Link href="/admin/review" className="card adm-link">
          <span className="adm-stat-icon"><AdmIcon name="review" /></span>
          <span className="adm-link-body">
            <span className="adm-stat-number">{home.needsReview}</span>
            <span className="adm-stat-label muted">review list →</span>
          </span>
        </Link>
        <Link href="/admin/questions" className="card adm-link">
          <span className="adm-stat-icon"><AdmIcon name="questions" /></span>
          <span className="adm-link-body">
            <span className="adm-stat-label adm-link-solo">questions (add / edit / upload →)</span>
          </span>
        </Link>
      </div>
    </div>
  );
}
