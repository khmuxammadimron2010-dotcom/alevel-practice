import Link from "next/link";
import { requireStudent } from "@/lib/auth";
import { Avatar } from "@/components/Avatar";
import { avatarPropsFor } from "@/lib/avatars-view";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { listSubjectCards } from "@/lib/student/catalog";
import { listMyAttempts } from "@/lib/student/attempts";
import { getMyDashboardResults } from "@/lib/student/progress";
import { teachersMarkEverything } from "@/lib/teacher-checking";
import { startTestAction } from "@/app/actions/attempts";
import { ProgressChart } from "@/components/ProgressChart";
import { logoutEverywhereAction } from "@/app/actions/auth";
import { SubjectTile } from "@/components/SubjectTile";
import { CardFx } from "@/components/wow/CardFx";
import { CountUp } from "@/components/wow/CountUp";
import { ShapeStage } from "@/components/wow/ShapeStage";
import { Welcome } from "@/components/wow/Welcome";
import { sceneForSubject, shapeForSubject, SHOWCASE } from "@/lib/wow/shapes";

export const metadata = { title: "My tests" };

// Student home: continue an unfinished test, pick a subject to practise, see my progress.
// Three small indexed queries, run in parallel (one wave). The only client JavaScript is decoration (components/wow).
export default async function DashboardPage() {
  const user = await requireStudent();
  const [subjects, unfinished, { progress, weakTopics }, settings] = await Promise.all([
    listSubjectCards(),
    listMyAttempts(user.id, true),
    getMyDashboardResults(user.id), // chart numbers + weak topics from one query
    getEffectiveSiteSettings(), // cached in memory: no query
  ]);

  // When teachers check the tests, only a CHECKED test has a score, so the wording says so.
  const teacherChecks = teachersMarkEverything();

  // The cloud in the greeting shows the shapes of the subjects the school really has (each shape once).
  const shapes = subjects.length > 0 ? [...new Set(subjects.map((s) => shapeForSubject(s.name)))] : SHOWCASE;

  const firstName = user.name.trim().split(/\s+/)[0] || user.name;
  const today = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

  return (
    <div className="stu-page">
      <Welcome name={firstName} />
      {/* Greeting: first name + today's date (UTC, so the server and the browser never disagree) + three small numbers. */}
      <header className="stu-hero">
        <div className="stu-hero-text">
          <p className="stu-date">{today}</p>
          {/* The student's OWN picture only (never anybody else's). */}
          <h1 className="person">
            <Avatar {...avatarPropsFor(user, { id: user.id, name: user.name, role: "student", avatarVersion: user.avatarVersion }, settings)} size="md" />
            <span>Welcome, {firstName}</span>
          </h1>
          {user.className && <p className="muted stu-class">Class: {user.className}</p>}
        </div>
        <ShapeStage shapes={shapes} dots={1100} zoom={0.84} className="wow-stage wow-stage-dash" />
        <dl className="stu-hero-stats">
          <div><dt>{teacherChecks ? "Tests marked" : "Tests finished"}</dt><dd><CountUp value={progress.points.length} /></dd></div>
          <div><dt>Unfinished</dt><dd><CountUp value={unfinished.length} /></dd></div>
          <div><dt>Subjects</dt><dd><CountUp value={subjects.length} /></dd></div>
        </dl>
      </header>

      {unfinished.length > 0 && (
        <div className="card section stu-card">
          <h2 className="stu-h2">Continue where you left off</h2>
          <ul className="plain-list stu-continue-list">
            {unfinished.map((a) => (
              <li key={a.id}>
                <Link href={`/test/${a.id}`} className="stu-continue">
                  <SubjectTile name={a.subject} />
                  <span className="stu-continue-main">
                    <span className="stu-continue-title">
                      {a.subject}
                      {a.topic ? ` - ${a.topic}` : ""} ({a.level ?? "AS + A2"})
                    </span>
                    <span className="muted stu-continue-date">started {a.startedAt.toISOString().slice(0, 10)}</span>
                  </span>
                  <span className="stu-continue-go" aria-hidden="true">Continue →</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* The student's lowest-scoring topics (own finished tests only), each with a one-click Start. */}
      <div className="card section stu-card">
        <h2 className="stu-h2">Topics to practise</h2>
        {weakTopics.length === 0 ? (
          <div className="stu-empty">
            <svg viewBox="0 0 48 48" className="stu-empty-art" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="24" cy="24" r="18" /><circle cx="24" cy="24" r="10" /><circle cx="24" cy="24" r="2.5" />
            </svg>
            <p className="muted">
              {teacherChecks
                ? "When your teacher has checked a test, your weakest topics will show up here."
                : "Finish a test and your weakest topics will show up here."}{" "}
              Not sure how it works? Read the{" "}
              <Link href="/help">help page</Link>.
            </p>
          </div>
        ) : (
          <>
            <p className="muted">These are the topics where your average score is lowest so far.</p>
            <ul className="plain-list">
              {weakTopics.map((w) => (
                <li key={w.topicId} className="weak-row stu-weak">
                  <span className="weak-name stu-weak-name">
                    {w.label}
                    <span className="muted stu-weak-tests">
                      {w.tests} test{w.tests === 1 ? "" : "s"}
                    </span>
                  </span>
                  <span className="stu-meter" role="img" aria-label={`Average ${w.percent} percent`}>
                    <span className={`stu-meter-fill stu-w-${Math.min(100, Math.max(0, Math.round(w.percent / 5) * 5))}`} />
                  </span>
                  <span className="weak-percent stu-weak-percent">
                    {w.percent}%
                    {w.provisional && <span className="badge badge-provisional">provisional</span>}
                  </span>
                  {/* A plain form (works without JavaScript): starts the test, or carries on with the unfinished one. */}
                  <form action={startTestAction} className="inline-form">
                    <input type="hidden" name="topic_id" value={w.topicId} />
                    <input type="hidden" name="subject_id" value={w.subjectId} />
                    <input type="hidden" name="level" value={w.startLevel} />
                    <button type="submit" className="btn btn-small" aria-label={`Start ${w.label}`}>
                      Start
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="card section stu-card">
        <h2 className="stu-h2">Start a test</h2>
        {subjects.length === 0 ? (
          <div className="stu-empty">
            <svg viewBox="0 0 48 48" className="stu-empty-art" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 10h14a4 4 0 0 1 4 4v24a3 3 0 0 0-3-3H8zM40 10H26v25h14z" />
            </svg>
            <p className="muted">There are no questions yet. Please check back soon.</p>
          </div>
        ) : (
          <>
            <p className="muted">Choose a subject, then a topic.</p>
            <div className="stu-subjects">
              {subjects.map((s) => (
                <Link key={s.id} href={`/subjects/${s.id}`} className="stu-subject">
                  <CardFx scene={sceneForSubject(s.name)} />
                  <SubjectTile name={s.name} />
                  <span className="stu-subject-name">{s.name}</span>
                  <span className="stu-chips">
                    <span className="stu-chip">{s.topics} topic{s.topics === 1 ? "" : "s"}</span>
                    <span className="stu-chip">{s.questions} question{s.questions === 1 ? "" : "s"}</span>
                  </span>
                  <span className="stu-subject-go" aria-hidden="true">Open →</span>
                </Link>
              ))}
            </div>
          </>
        )}
      </div>

      <ProgressChart
        points={progress.points}
        emptyText={teacherChecks ? "Nothing to show yet. Your scores will appear here when your teacher has checked a test." : undefined}
        averages={[
          { title: "Average per subject", rows: progress.bySubject },
          { title: "Average per topic", rows: progress.byTopic },
        ]}
      />

      <div className="toolbar section stu-footer-bar">
        <Link href="/history" className="stu-history-link">See all my tests →</Link>
        <form action={logoutEverywhereAction}>
          <button type="submit" className="btn btn-small btn-ghost">Log out everywhere</button>
        </form>
      </div>
    </div>
  );
}
