import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { query } from "@/lib/db";

// Admin home. Phase 2 adds question upload, phase 5 adds class/student results and charts.
export default async function AdminPage() {
  const user = await requireAdmin();
  const [counts] = await query<{ students: number; classes: number; questions: number }>(
    `SELECT (SELECT count(*) FROM users WHERE role = 'student')::int AS students,
            (SELECT count(*) FROM classes)::int AS classes,
            (SELECT count(*) FROM questions)::int AS questions`,
  );

  return (
    <div>
      <h1>Admin</h1>
      <p className="muted">Signed in as {user.email}</p>
      <div className="stats">
        <div className="card stat">
          <div className="stat-number">{counts.students}</div>
          <div className="muted">students registered</div>
        </div>
        <Link href="/admin/classes" className="card stat stat-link">
          <div className="stat-number">{counts.classes}</div>
          <div className="muted">classes (manage →)</div>
        </Link>
        <div className="card stat">
          <div className="stat-number">{counts.questions}</div>
          <div className="muted">questions</div>
        </div>
      </div>
    </div>
  );
}
