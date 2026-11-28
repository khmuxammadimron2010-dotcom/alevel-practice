import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { TeacherHome } from "./TeacherHome";
import { AutoRefresh } from "@/components/AutoRefresh";
import { env } from "@/lib/env";
import { formatClock, getDashboardStats, workerAdvice } from "@/lib/admin/dashboard";
import { getMarkingState } from "@/lib/marking-status";
import { formatAge, formatDateTime } from "@/lib/format";
import { AdmIcon } from "./AdminIcons";
import { todayLabel } from "./today-label";

export const metadata = { title: "Teacher dashboard" };

const number = (n: number) => n.toLocaleString("en-US");

// Teacher dashboard: the marking queue, answers that need review, today's AI usage, quick links.
// One small query for all the numbers; no client JavaScript.
export default async function AdminPage() {
  const user = await requireStaff();
  // An approved teacher gets their own dashboard (only their classes). The queue, AI usage and teacher approvals below
  // are the Main Admin's only.
  // Both dashboards refresh themselves every 10 seconds while they are open (components/AutoRefresh.tsx).
  if (user.role === "teacher") {
    return (
      <>
        <AutoRefresh seconds={10} />
        <TeacherHome />
      </>
    );
  }
  const stats = await getDashboardStats(env.aiDailyTokenCap);
  const worker = getMarkingState(); // kept in memory by the marking worker of THIS server
  const waiting = stats.queue.queued + stats.queue.marking;
  const advice = workerAdvice(worker.mode);
  const pausedUntil = worker.pausedUntil > Date.now() ? new Date(worker.pausedUntil) : null;

  const cap = stats.ai.cap;
  const meterState = stats.ai.capReached ? "adm-meter-error" : stats.ai.capNearlyReached ? "adm-meter-warn" : "";

  return (
    <div className="adm-page">
      <AutoRefresh seconds={10} />

      <header className="adm-hero">
        <div className="adm-hero-text">
          <p className="adm-eyebrow">{todayLabel()}</p>
          <h1>Main Admin</h1>
          <p className="adm-hero-line">Welcome back. Here is how Dombit International School is doing right now.</p>
          <p className="muted adm-hero-meta">Signed in as {user.email}</p>
        </div>
        {/* Rendered on the server, so the time moves every time AutoRefresh re-reads the page. */}
        <p className="muted dashboard-updated adm-updated">Last updated {formatClock(new Date())} (refreshes every 10 seconds)</p>
      </header>

      <div className="adm-pair">
        <section className={`card adm-card ${stats.pendingTeachers > 0 ? "adm-card-attention" : ""}`}>
          <h2 className="adm-h2">Teachers</h2>
          <div className="adm-stat adm-stat-big">
            <span className="adm-stat-icon"><AdmIcon name="teacherWaiting" /></span>
            <div className="adm-stat-body">
              <p className="adm-stat-line">
                <span className="adm-stat-number">{stats.pendingTeachers}</span>{" "}
                <span className="muted">teacher{stats.pendingTeachers === 1 ? "" : "s"} waiting</span>
              </p>
            </div>
          </div>
          <p className="adm-card-link">
            <Link href="/admin/teachers">{stats.pendingTeachers > 0 ? "Review the waiting teachers →" : "Open the teachers page"}</Link>
          </p>
        </section>

        <section className={`card adm-card ${stats.needsReview > 0 ? "adm-card-attention" : ""}`}>
          <h2 className="adm-h2">Answers needing review</h2>
          <div className="adm-stat adm-stat-big">
            <span className="adm-stat-icon"><AdmIcon name="review" /></span>
            <div className="adm-stat-body">
              <p className="adm-stat-line">
                <span className="adm-stat-number">{stats.needsReview}</span>{" "}
                <span className="muted">answer{stats.needsReview === 1 ? "" : "s"} the AI was not sure about</span>
              </p>
            </div>
          </div>
          <p className="adm-card-link">
            <Link href="/admin/review">{stats.needsReview > 0 ? "Open the review list →" : "Open the review list"}</Link>
          </p>
        </section>
      </div>

      <section className="card adm-card adm-block">
        <h2 className="adm-h2">Marking queue</h2>
        <div className="adm-stats">
          <div className="adm-stat">
            <span className="adm-stat-icon"><AdmIcon name="queue" /></span>
            <div className="adm-stat-body">
              <div className="adm-stat-number">{stats.queue.queued}</div>
              <div className="adm-stat-label muted">tests waiting</div>
            </div>
          </div>
          <div className="adm-stat">
            <span className="adm-stat-icon"><AdmIcon name="marking" /></span>
            <div className="adm-stat-body">
              <div className="adm-stat-number">{stats.queue.marking}</div>
              <div className="adm-stat-label muted">being marked now</div>
            </div>
          </div>
          <div className="adm-stat">
            <span className="adm-stat-icon"><AdmIcon name="clock" /></span>
            <div className="adm-stat-body">
              <div className="adm-stat-number">{stats.queue.oldestWaiting && waiting > 0 ? formatAge(stats.queue.oldestWaiting) : "–"}</div>
              <div className="adm-stat-label muted">oldest waiting</div>
            </div>
          </div>
        </div>
        <p className="adm-worker">
          <span className="adm-worker-icon"><AdmIcon name="worker" /></span>
          <span>
            Marking worker: <span className={`badge badge-${worker.mode}`}>{worker.mode}</span> {advice.text}
            {worker.reason && worker.mode !== "idle" && worker.mode !== "working" && <span className="muted"> ({worker.reason})</span>}
            {pausedUntil && <span className="muted"> Until {formatDateTime(pausedUntil)}.</span>}
          </span>
        </p>
        {advice.nextStep && (
          <p className={worker.mode === "stopped" ? "error" : "notice-amber"} role={worker.mode === "stopped" ? "alert" : "status"}>
            {advice.nextStep}
          </p>
        )}
      </section>

      <section className="card adm-card adm-block">
        <h2 className="adm-h2">AI usage today (UTC day)</h2>
        {stats.ai.capReached && (
          <p className="error" role="alert">
            Daily token cap reached. The AI is paused until tomorrow (UTC); finished tests are safe in the queue and will be marked then.
          </p>
        )}
        {stats.ai.capNearlyReached && (
          <p className="notice-amber" role="status">
            AI cap nearly reached: {stats.ai.capPercent}% of today&apos;s {number(stats.ai.cap ?? 0)} tokens are used. If it runs out, marking pauses until
            tomorrow (UTC) and finished tests wait in the queue. To allow more today, raise AI_DAILY_TOKEN_CAP and restart the server.
          </p>
        )}
        {cap !== null && cap > 0 && (
          <div className="adm-usage">
            <progress className={`adm-meter ${meterState}`} max={cap} value={Math.min(stats.ai.totalTokens, cap)} aria-label="Share of the daily token cap used today">
              {stats.ai.capPercent}%
            </progress>
            <p className="adm-usage-text muted">{stats.ai.capPercent}% of the daily cap used</p>
          </div>
        )}
        <div className="adm-stats">
          <div className="adm-stat">
            <span className="adm-stat-icon"><AdmIcon name="tokens" /></span>
            <div className="adm-stat-body">
              <div className="adm-stat-number">{number(stats.ai.totalTokens)}</div>
              <div className="adm-stat-label muted">tokens used ({number(stats.ai.inputTokens)} in + {number(stats.ai.outputTokens)} out)</div>
            </div>
          </div>
          <div className="adm-stat">
            <span className="adm-stat-icon"><AdmIcon name="requests" /></span>
            <div className="adm-stat-body">
              <div className="adm-stat-number">{number(stats.ai.requests)}</div>
              <div className="adm-stat-label muted">requests</div>
            </div>
          </div>
          <div className="adm-stat">
            <span className="adm-stat-icon"><AdmIcon name="cap" /></span>
            <div className="adm-stat-body">
              <div className="adm-stat-number">{stats.ai.cap === null ? "none" : number(stats.ai.cap)}</div>
              <div className="adm-stat-label muted">daily token cap (AI_DAILY_TOKEN_CAP)</div>
            </div>
          </div>
        </div>
      </section>

      <h2 className="adm-h2 adm-quick-title">Quick links</h2>
      <div className="adm-groups">
        <div className="adm-group">
          <h3 className="adm-group-title">People</h3>
          <div className="adm-links">
            <Link href="/admin/students" className="card adm-link">
              <span className="adm-stat-icon"><AdmIcon name="students" /></span>
              <span className="adm-link-body">
                <span className="adm-stat-number">{stats.counts.students}</span>
                <span className="adm-stat-label muted">students (see all →)</span>
              </span>
            </Link>
            <Link href="/admin/teachers" className="card adm-link">
              <span className="adm-stat-icon"><AdmIcon name="teachers" /></span>
              <span className="adm-link-body">
                <span className="adm-stat-number">{stats.pendingTeachers}</span>
                <span className="adm-stat-label muted">teachers waiting (approve →)</span>
              </span>
            </Link>
            <Link href="/admin/classes" className="card adm-link">
              <span className="adm-stat-icon"><AdmIcon name="classes" /></span>
              <span className="adm-link-body">
                <span className="adm-stat-number">{stats.counts.classes}</span>
                <span className="adm-stat-label muted">classes (results &amp; charts →)</span>
              </span>
            </Link>
          </div>
        </div>
        <div className="adm-group">
          <h3 className="adm-group-title">Content</h3>
          <div className="adm-links">
            <Link href="/admin/subjects" className="card adm-link">
              <span className="adm-stat-icon"><AdmIcon name="subjects" /></span>
              <span className="adm-link-body">
                <span className="adm-stat-number">{stats.counts.subjects}</span>
                <span className="adm-stat-label muted">subjects (manage →)</span>
              </span>
            </Link>
            <Link href="/admin/questions" className="card adm-link">
              <span className="adm-stat-icon"><AdmIcon name="questions" /></span>
              <span className="adm-link-body">
                <span className="adm-stat-number">{stats.counts.questions}</span>
                <span className="adm-stat-label muted">questions (manage / upload →)</span>
              </span>
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
