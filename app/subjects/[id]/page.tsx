import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStudent } from "@/lib/auth";
import { getSubjectWithTopics } from "@/lib/student/catalog";
import { startTestAction } from "@/app/actions/attempts";
import { SubjectTile } from "@/components/SubjectTile";
import { CardFx } from "@/components/wow/CardFx";
import { ShapeStage } from "@/components/wow/ShapeStage";
import { shapeForSubject } from "@/lib/wow/shapes";
import { paperOf, parsePaperFilter, sortTopics } from "@/lib/student/topic-order";

// Student: the topics of one subject, how many questions each has, and a Start button.
// Each row is a plain form: it works without JavaScript.
export default async function SubjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ notice?: string; paper?: string }>;
}) {
  await requireStudent();
  const subject = await getSubjectWithTopics(Number((await params).id));
  if (!subject) notFound();
  const { notice, paper } = await searchParams;
  // Paper 1 / Paper 2 filter (shown only when the subject has both) and a natural order: 1, 2, 3 ... 10, 11 (not 1, 10, 11, 2).
  const papers = new Set(subject.topics.map((t) => paperOf(t.name)));
  const filter = papers.size > 1 ? parsePaperFilter(paper) : null;
  const topics = sortTopics(subject.topics).filter((t) => filter === null || paperOf(t.name) === filter);

  return (
    <div className="stu-page">
      <p><Link href="/dashboard" className="stu-back">← My tests</Link></p>
      <header className="stu-subject-head">
        <SubjectTile name={subject.name} large />
        <div>
          <h1>{subject.name}</h1>
          <p className="muted stu-sub">
            {subject.topics.length} topic{subject.topics.length === 1 ? "" : "s"}
          </p>
        </div>
        <ShapeStage shapes={[shapeForSubject(subject.name)]} dots={1300} zoom={0.68} className="wow-stage wow-stage-dash wow-stage-subject" />
      </header>
      {notice === "empty" && <p className="error" role="alert">There are no questions for that choice yet. Please pick another level.</p>}
      {notice === "cooldown" && <p className="error" role="alert">Please wait a few minutes before starting or retaking another test.</p>}

      <div className="card section stu-card">
        {subject.topics.length === 0 ? (
          <div className="stu-empty">
            <svg viewBox="0 0 48 48" className="stu-empty-art" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 10h14a4 4 0 0 1 4 4v24a3 3 0 0 0-3-3H8zM40 10H26v25h14z" />
            </svg>
            <p className="muted">There are no questions in this subject yet.</p>
          </div>
        ) : (
          <>
            <p className="muted">
              Pick a level, then press Start. If you already have an unfinished test for the same topic and level,
              you will carry on with it.
            </p>
            {papers.size > 1 && (
              <nav className="toolbar" aria-label="Choose a paper">
                <Link href={`/subjects/${subject.id}`} className={filter === null ? "btn btn-small" : "btn btn-small btn-ghost"}>All papers</Link>
                <Link href={`/subjects/${subject.id}?paper=1`} className={filter === 1 ? "btn btn-small" : "btn btn-small btn-ghost"}>Paper 1</Link>
                <Link href={`/subjects/${subject.id}?paper=2`} className={filter === 2 ? "btn btn-small" : "btn btn-small btn-ghost"}>Paper 2</Link>
                {papers.has(4) && <Link href={`/subjects/${subject.id}?paper=4`} className={filter === 4 ? "btn btn-small" : "btn btn-small btn-ghost"}>Paper 4</Link>}
              </nav>
            )}
            <ul className="plain-list stu-topics">
              {topics.map((t) => {
                const both = t.asCount + t.a2Count;
                // Start on "both" when both levels have questions, otherwise on the one that has some.
                const initial = t.asCount > 0 && t.a2Count > 0 ? "both" : t.asCount > 0 ? "AS" : "A2";
                return (
                  <li key={t.id} className="stu-topic">
                    {/* Computer Science: bits rain through the row under the mouse */}
                    {shapeForSubject(subject.name) === "cube" && <CardFx shape="cube" bitsOnly />}
                    <div className="stu-topic-info">
                      <span className="stu-topic-name">{t.name}</span>
                      <span className="stu-chips">
                        <span className="stu-chip">{both} question{both === 1 ? "" : "s"}</span>
                        {t.asCount > 0 && <span className="stu-chip">AS {t.asCount}</span>}
                        {t.a2Count > 0 && <span className="stu-chip">A2 {t.a2Count}</span>}
                      </span>
                    </div>
                    <form action={startTestAction} className="inline-form stu-topic-form">
                      <input type="hidden" name="topic_id" value={t.id} />
                      <input type="hidden" name="subject_id" value={subject.id} />
                      <select name="level" defaultValue={initial} aria-label={`Level for ${t.name}`}>
                        <option value="both" disabled={t.asCount === 0 || t.a2Count === 0}>AS and A2 ({both})</option>
                        <option value="AS" disabled={t.asCount === 0}>AS only ({t.asCount})</option>
                        <option value="A2" disabled={t.a2Count === 0}>A2 only ({t.a2Count})</option>
                      </select>
                      <button type="submit" className="btn btn-small">Start</button>
                    </form>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
