import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { blankEntryIsRight, getAttemptForReview, type ReviewAnswer } from "@/lib/admin/review";
import { formatDateTime } from "@/lib/format";
import { letterOf, parseFillAnswer, parseMatchAnswer, splitBlankText } from "@/lib/question-answer";
import { KeepAiButton, OverrideForm } from "./OverrideForm";

const STATUS_TEXT = { in_progress: "In progress", queued: "Waiting to be marked", marking: "Being marked", done: "Done" } as const;
const MARKER_TEXT = { code: "code (instant)", ai: "the AI", teacher: "a teacher" } as const;

/** What the student wrote, as text (multiple choice stores the option's number). */
function studentAnswer(a: ReviewAnswer): string {
  if (a.answer.trim() === "") return "No answer";
  if (a.type === "mcq") return a.options?.[Number(a.answer)] ?? "No answer";
  return a.answer;
}

/** The student's entries for a fill_blank / match answer, with the official answer beside each (teacher only). */
function StructuredAnswer({ a }: { a: ReviewAnswer }) {
  if (a.type === "fill_blank") {
    const given = parseFillAnswer(a.answer, a.blankCount ?? a.scheme.blanks?.length ?? 0);
    return (
      <ol className="qt-entries qt-teacher">
        {given.map((value, i) => {
          const blank = a.scheme.blanks?.[i];
          const right = blank ? blankEntryIsRight(value, blank.accepted) : null;
          return (
            <li key={i}>
              <span className={right === null ? "" : right ? "result-good" : "result-bad"}>
                {right === null ? "" : right ? "✓ " : "✗ "}
                {value.trim() === "" ? "(left empty)" : value}
              </span>
              {blank && (
                <span className="muted">
                  {" "}— accepted: {blank.accepted.map((x) => `"${x}"`).join(", ")} ({blank.marks} mark{blank.marks === 1 ? "" : "s"})
                </span>
              )}
            </li>
          );
        })}
      </ol>
    );
  }
  const given = parseMatchAnswer(a.answer, a.items?.length ?? a.scheme.pairs?.length ?? 0);
  const choiceText = (n: number | null) => (n === null || n >= (a.options?.length ?? 0) ? "no answer" : `${letterOf(n)}. ${a.options?.[n] ?? ""}`);
  return (
    <ol className="qt-entries qt-teacher">
      {given.map((choice, i) => {
        const pair = a.scheme.pairs?.[i];
        const right = pair ? choice === pair.option : null;
        return (
          <li key={i}>
            <span className={right === null ? "" : right ? "result-good" : "result-bad"}>
              {right === null ? "" : right ? "✓ " : "✗ "}
              Item {i + 1}{a.items?.[i] ? ` (${a.items[i]})` : ""} → {choiceText(choice)}
            </span>
            {pair && (
              <span className="muted">
                {" "}— correct: {choiceText(pair.option)} ({pair.marks} mark{pair.marks === 1 ? "" : "s"})
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** The question text for the teacher: a fill_blank text shows its blanks as (1) ______ instead of {{1}}. */
function teacherQuestionText(a: ReviewAnswer): string {
  if (a.type !== "fill_blank") return a.text;
  return splitBlankText(a.text, a.blankCount ?? 0)
    .map((part) => (part.kind === "text" ? part.text : `(${part.index + 1}) ______`))
    .join("");
}

/** The OFFICIAL marking scheme. Teacher only: this page is admin-only and nothing here reaches a student. */
function Scheme({ a }: { a: ReviewAnswer }) {
  const s = a.scheme;
  const hasPoints = (s.points?.length ?? 0) > 0;
  const hasAccepted = (s.acceptedAnswers?.length ?? 0) > 0;
  return (
    <details className="scheme-box" open={a.needsReview}>
      <summary>Official marking scheme (teacher only)</summary>
      {hasPoints && (
        <ol>
          {s.points!.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ol>
      )}
      {s.hasImage && (
        // The picture comes from an admin-only route (requireAdmin); students can never open it.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/admin/questions/${a.questionId}/scheme-image`} alt="Official mark scheme" className="q-image" loading="lazy" />
      )}
      {a.type === "mcq" && s.correctOption && <p>Correct option: <strong>{s.correctOption}</strong></p>}
      {a.type === "short" && hasAccepted && (
        <>
          <p>Accepted answers (case does not matter):</p>
          <ul>
            {s.acceptedAnswers!.map((x, i) => (
              <li key={i}><code>{x}</code></li>
            ))}
          </ul>
        </>
      )}
      {a.type === "fill_blank" && (s.blanks?.length ?? 0) > 0 && (
        <>
          <p>Accepted answers per blank (case and extra spaces do not matter):</p>
          <ol>
            {s.blanks!.map((b, i) => (
              <li key={i}>
                {b.accepted.map((x, k) => (
                  <span key={k}>{k > 0 && ", "}<code>{x}</code></span>
                ))}{" "}
                <span className="muted">({b.marks} mark{b.marks === 1 ? "" : "s"})</span>
              </li>
            ))}
          </ol>
        </>
      )}
      {a.type === "match" && (s.pairs?.length ?? 0) > 0 && (
        <>
          <p>Correct pairs:</p>
          <ol>
            {s.pairs!.map((p, i) => (
              <li key={i}>
                {a.items?.[i] ?? `Item ${i + 1}`} → <strong>{letterOf(p.option)}</strong>. {a.options?.[p.option] ?? ""}{" "}
                <span className="muted">({p.marks} mark{p.marks === 1 ? "" : "s"})</span>
              </li>
            ))}
          </ol>
        </>
      )}
      {!hasPoints && !s.hasImage && !(a.type === "mcq" && s.correctOption) && !(a.type === "short" && hasAccepted) &&
        !(a.type === "fill_blank" && (s.blanks?.length ?? 0) > 0) && !(a.type === "match" && (s.pairs?.length ?? 0) > 0) && (
        <p className="muted">No marking scheme is stored for this question.</p>
      )}
    </details>
  );
}

// Teacher: open one attempt and see everything about each answer, then change the mark or keep the AI's.
// Two queries. Admin only: requireAdmin runs first, and every action below calls it again.
export default async function AttemptReviewPage({ params }: { params: Promise<{ id: string }> }) {
  await requireStaff();
  const attemptId = Number((await params).id);
  if (!Number.isInteger(attemptId) || attemptId < 1) notFound();

  const found = await getAttemptForReview(attemptId);
  if (!found) notFound();
  const { attempt, answers } = found;
  const canMark = attempt.status !== "in_progress"; // an unfinished test has nothing to mark yet

  return (
    <div>
      <p>
        <Link href={`/admin/students/${attempt.studentId}`}>← {attempt.studentName}</Link> · <Link href="/admin/review">Review list</Link>
        {attempt.classId && <> · <Link href={`/admin/classes/${attempt.classId}`}>{attempt.className}</Link></>}
      </p>
      <h1>
        {attempt.subject}
        {attempt.topic ? ` - ${attempt.topic}` : ""} <span className="muted">({attempt.level ?? "AS + A2"})</span>
      </h1>

      <div className="card section">
        <p>
          <strong>{attempt.studentName}</strong> <span className={`badge badge-${attempt.status}`}>{STATUS_TEXT[attempt.status]}</span> started {formatDateTime(attempt.startedAt)}
          {attempt.doneAt && <> · finished marking {formatDateTime(attempt.doneAt)}</>}
        </p>
        {attempt.status === "done" && attempt.totalMark !== null && attempt.maxTotal ? (
          <p className="big-score">
            {attempt.totalMark} / {attempt.maxTotal} <span className="muted">({Math.round((100 * attempt.totalMark) / attempt.maxTotal)}%)</span>
          </p>
        ) : (
          <p className="muted">The total appears when every answer is marked.</p>
        )}
        {!canMark && <p className="muted">This test has not been finished by the student yet, so there is nothing to mark.</p>}
      </div>

      {answers.map((a, i) => (
        <section className="card question" key={a.answerId} id={`answer-${a.answerId}`}>
          <div className="q-head">
            <strong>Question {i + 1}</strong>
            <span className="muted">{a.maxMarks} mark{a.maxMarks === 1 ? "" : "s"}</span>
          </div>
          <p className="q-text">{teacherQuestionText(a)}</p>
          {a.imageUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={a.imageUrl} alt="Picture for this question" className="q-image" loading="lazy" />
          )}

          <p><span className="muted">Student&apos;s answer:</span></p>
          {a.type === "fill_blank" || a.type === "match" ? (
            // The entries come WITH the official answers: this page is for staff only (requireStaff above).
            <StructuredAnswer a={a} />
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
              Changed by {a.overriddenByName ?? "a teacher"} on {formatDateTime(a.overriddenAt)}. Original ({a.originalMarkedBy ? MARKER_TEXT[a.originalMarkedBy] : "unknown"}):{" "}
              {a.originalMark === null ? "no mark" : `${a.originalMark} / ${a.maxMarks}`}
              {a.originalFeedback ? ` — “${a.originalFeedback}”` : ""}
            </p>
          )}
          {a.reviewedAt && !a.overriddenAt && <p className="muted">Reviewed by {a.reviewedByName ?? "a teacher"} on {formatDateTime(a.reviewedAt)}: the AI&apos;s mark was kept.</p>}

          <Scheme a={a} />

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
