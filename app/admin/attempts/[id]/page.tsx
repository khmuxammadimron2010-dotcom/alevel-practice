import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { Avatar } from "@/components/Avatar";
import { avatarPropsFor } from "@/lib/avatars-view";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { blankEntryIsRight, getAttemptForReview, type ReviewAnswer } from "@/lib/admin/review";
import { formatDateTime } from "@/lib/format";
import { teachersMarkEverything } from "@/lib/teacher-checking";
import { getCheckAccess } from "@/lib/admin/checking";
import { QuestionText } from "@/components/QuestionText";
import { Scheme, StructuredAnswer, teacherQuestionText } from "../../AnswerView";
import { KeepAiButton, OverrideForm } from "./OverrideForm";

const STATUS_TEXT = { in_progress: "In progress", queued: "Waiting to be marked", marking: "Being marked", done: "Done" } as const;
const MARKER_TEXT = { code: "code (instant)", ai: "the AI", teacher: "a teacher" } as const;

/** What the student wrote, as text (multiple choice stores the option's number). */
function studentAnswer(a: ReviewAnswer): string {
  if (a.answer.trim() === "") return "No answer";
  if (a.type === "mcq" || a.type === "pic_mcq") return a.options?.[Number(a.answer)] ?? "No answer";
  return a.answer;
}

// Teacher: open one attempt and see everything about each answer, then change the mark or keep the AI's.
// Staff only: requireStaff runs first, and every action below calls it again.
export default async function AttemptReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff();
  const attemptId = Number((await params).id);
  if (!Number.isInteger(attemptId) || attemptId < 1) notFound();

  const found = await getAttemptForReview(attemptId);
  if (!found) notFound();
  const { attempt, answers } = found;
  const settings = await getEffectiveSiteSettings(); // cached in memory: no query
  // Teachers check every test: a waiting test is marked as a whole on the check page, only by those who check its subject.
  const waitingForTeacher = teachersMarkEverything() && (attempt.status === "queued" || attempt.status === "marking");
  const mayCheck = waitingForTeacher && (await getCheckAccess(staff.id, attemptId)) !== null;
  const canMark = attempt.status !== "in_progress" && !waitingForTeacher; // an unfinished test has nothing to mark yet

  return (
    <div>
      <p>
        <Link href={`/admin/students/${attempt.studentId}`}>← {attempt.studentName}</Link> · {teachersMarkEverything() ? <Link href="/admin/check">Tests to check</Link> : <Link href="/admin/review">Review list</Link>}
        {attempt.classId && <> · <Link href={`/admin/classes/${attempt.classId}`}>{attempt.className}</Link></>}
      </p>
      <h1>
        {attempt.subject}
        {attempt.topic ? ` - ${attempt.topic}` : ""} <span className="muted">({attempt.level ?? "AS + A2"})</span>
      </h1>

      <div className="card section">
        <p>
          <span className="person">
            <Avatar {...avatarPropsFor(staff, { id: attempt.studentId, name: attempt.studentName, role: "student", avatarVersion: attempt.studentAvatarVersion }, settings)} size="sm" />
            <strong>{attempt.studentName}</strong>
          </span>{" "}<span className={`badge badge-${attempt.status}`}>{waitingForTeacher ? "Waiting for a teacher" : STATUS_TEXT[attempt.status]}</span> started {formatDateTime(attempt.startedAt)}
          {attempt.doneAt && <> · finished marking {formatDateTime(attempt.doneAt)}</>}
        </p>
        {attempt.status === "done" && attempt.totalMark !== null && attempt.maxTotal ? (
          <p className="big-score">
            {attempt.totalMark} / {attempt.maxTotal} <span className="muted">({Math.round((100 * attempt.totalMark) / attempt.maxTotal)}%)</span>
          </p>
        ) : (
          <p className="muted">The total appears when every answer is marked.</p>
        )}
        {attempt.status === "in_progress" && <p className="muted">This test has not been finished by the student yet, so there is nothing to mark.</p>}
        {waitingForTeacher && (
          <p className="notice-amber" role="status">
            {mayCheck ? (
              <>This test is waiting to be checked. <Link href={`/admin/check/${attempt.id}`}>Check this test →</Link></>
            ) : (
              <>This test is waiting to be checked by a {attempt.subject} teacher. The student cannot see any marks yet.</>
            )}
          </p>
        )}
      </div>

      {answers.map((a, i) => (
        <section className="card question" key={a.answerId} id={`answer-${a.answerId}`}>
          <div className="q-head">
            <strong>Question {i + 1}</strong>
            <span className="muted">{a.maxMarks} mark{a.maxMarks === 1 ? "" : "s"}</span>
          </div>
          {a.imageUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={a.imageUrl} alt="Picture for this question" className="q-image" loading="lazy" />
          )}
          <QuestionText text={teacherQuestionText(a)} />

          <p><span className="muted">Student&apos;s answer:</span></p>
          {a.type === "fill_blank" || a.type === "match" ? (
            // The entries come WITH the official answers: this page is for staff only (requireStaff above).
            <StructuredAnswer a={a} blankIsRight={blankEntryIsRight} />
          ) : (
            <p className="your-answer">{studentAnswer(a)}</p>
          )}

          <p>
            <strong>{a.mark === null ? "Not marked yet" : `${a.mark} / ${a.maxMarks}`}</strong>
            {a.markedBy && <span className="muted"> · marked by {MARKER_TEXT[a.markedBy]}</span>}
            {a.needsReview && <span className="badge badge-needs-review">needs review</span>}
          </p>

          {a.needsReview && a.reviewReason && <p className="warn">Why it needs review: {a.reviewReason}</p>}

          {a.awardedPoints && a.awardedPoints.length > 0 && (
            <div>
              <p><span className="muted">Scheme points the AI awarded:</span></p>
              <ul>
                {a.awardedPoints.map((p, k) => (
                  <li key={k}>{p}</li>
                ))}
              </ul>
            </div>
          )}

          {a.feedback && (
            <>
              <p><span className="muted">Feedback the student sees:</span></p>
              <p className="feedback">{a.feedback}</p>
            </>
          )}

          {a.overriddenAt && (
            <p className="muted">
              Changed by{" "}
              {a.overriddenBy ? (
                <span className="person">
                  <Avatar {...avatarPropsFor(staff, { id: a.overriddenBy.id, name: a.overriddenByName ?? "a teacher", role: a.overriddenBy.role, avatarVersion: a.overriddenBy.avatarVersion }, settings)} size="sm" />
                  {a.overriddenByName ?? "a teacher"}
                </span>
              ) : (
                "a teacher"
              )}{" "}
              on {formatDateTime(a.overriddenAt)}. Original ({a.originalMarkedBy ? MARKER_TEXT[a.originalMarkedBy] : "unknown"}):{" "}
              {a.originalMark === null ? "no mark" : `${a.originalMark} / ${a.maxMarks}`}
              {a.originalFeedback ? ` — “${a.originalFeedback}”` : ""}
            </p>
          )}
          {a.reviewedAt && !a.overriddenAt && (
            <p className="muted">
              {a.markedBy === "teacher" ? (
                <>Checked by {a.reviewedByName ?? "a teacher"} on {formatDateTime(a.reviewedAt)}.</>
              ) : (
                <>Reviewed by {a.reviewedByName ?? "a teacher"} on {formatDateTime(a.reviewedAt)}: the AI&apos;s mark was kept.</>
              )}
            </p>
          )}

          <Scheme a={a} open={a.needsReview} />

          {canMark && (
            <div className="review-controls">
              {/* The key makes the form start fresh with the saved values after a save. */}
              <OverrideForm
                key={`${a.answerId}-${a.mark}-${a.overriddenAt?.getTime() ?? 0}`}
                answerId={a.answerId}
                maxMarks={a.maxMarks}
                mark={a.mark}
                feedback={a.feedback}
              />
              {a.needsReview && <KeepAiButton answerId={a.answerId} />}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
