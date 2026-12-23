import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { getCheckAccess, parseCheckId, suggestMark } from "@/lib/admin/checking";
import { blankEntryIsRight, getAttemptForReview, MAX_FEEDBACK_CHARS, type ReviewAnswer } from "@/lib/admin/review";
import { isAnswered, letterOf } from "@/lib/question-answer";
import { formatDateTime } from "@/lib/format";
import { QuestionText } from "@/components/QuestionText";
import { Scheme, StructuredAnswer, teacherQuestionText, WrittenAnswer } from "../../AnswerView";
import { AiSuggest } from "./AiSuggest";
import { openRouterConfigured } from "@/lib/admin/ai-suggest";
import { CheckForm } from "./CheckForm";

export const metadata = { title: "Check a test" };

/** The student's answer, readable for every question type. */
function Answer({ a }: { a: ReviewAnswer }) {
  if (a.type === "fill_blank" || a.type === "match") return <StructuredAnswer a={a} blankIsRight={blankEntryIsRight} />;
  if (!isAnswered(a.type, a.answer)) return <p className="your-answer">No answer</p>;
  if (a.type === "mcq" || a.type === "pic_mcq") {
    const n = Number(a.answer);
    const chosen = a.options?.[n];
    return <p className="your-answer">{chosen === undefined ? "No answer" : `${letterOf(n)}. ${chosen}`}</p>;
  }
  return <WrittenAnswer a={a} />;
}

// Staff: mark every answer of ONE waiting test. requireStaff first; then the database decides whether this person
// checks this subject (if not, the page is "not found", like a test that does not exist).
export default async function CheckTestPage({ params }: { params: Promise<{ attemptId: string }> }) {
  const staff = await requireStaff();
  const attemptId = parseCheckId((await params).attemptId);
  if (!attemptId) notFound();

  const access = await getCheckAccess(staff.id, attemptId);
  if (!access) notFound();

  if (access.state === "done") {
    return (
      <div>
        <p><Link href="/admin/check">← Tests to check</Link></p>
        <h1>Already checked</h1>
        <div className="card section">
          <p>
            This test has already been checked
            {access.checkedByName ? ` by ${access.checkedByName}` : ""}
            {access.checkedAt ? ` on ${formatDateTime(access.checkedAt)}` : ""}. The student can see the marks.
          </p>
          <p><Link href={`/admin/attempts/${attemptId}`}>Open the marked test →</Link></p>
        </div>
      </div>
    );
  }

  const found = await getAttemptForReview(attemptId);
  if (!found) notFound();
  const { attempt, answers } = found;

  return (
    <div>
      <p><Link href="/admin/check">← Tests to check</Link></p>
      <h1>
        {attempt.subject}
        {attempt.topic ? ` - ${attempt.topic}` : ""} <span className="muted">({attempt.level ?? "AS + A2"})</span>
      </h1>
      <div className="card section">
        <p>
          <strong>{attempt.studentName}</strong>
          {attempt.className ? ` · ${attempt.className}` : ""}
          {access.inProgress ? <> · still working on the test</> : access.finishedAt && <> · finished {formatDateTime(access.finishedAt)}</>}
        </p>
        {/* What the student did during the test (teacher only): leaving the page, blocked copy / paste. */}
        <p className="muted" data-test="integrity">
          {access.awayCount === 0 && access.pasteBlocks === 0 && access.copyBlocks === 0
            ? "During the test: stayed on the page, no copy or paste attempts."
            : `During the test: left the page ${access.awayCount} time${access.awayCount === 1 ? "" : "s"} (${Math.round(access.awaySeconds / 60 * 10) / 10} min away) · paste blocked ${access.pasteBlocks} · copy blocked ${access.copyBlocks}.`}
        </p>
        {access.inProgress ? (
          <p className="muted">
            The student is still working and has sent you the answers below. Give them marks and press &quot;Save for later&quot;.
            The student sees nothing yet. When they hand in the whole test, it comes back to your list so you can mark the
            rest and finish checking.
          </p>
        ) : (
          <p className="muted">
            Give every answer a mark. The student sees nothing until you press &quot;Finish checking and send to student&quot;.
            Empty answers start at 0.
          </p>
        )}
      </div>

      <CheckForm attemptId={attempt.id} canFinish={!access.inProgress}>
        {answers.map((a, i) => {
          if (access.inProgress && !a.sent) return null; // not sent yet: not for the teacher
          const suggestion = suggestMark(a);
          const shownMark = String(a.mark ?? (isAnswered(a.type, a.answer) ? "" : "0")); // an empty answer starts at 0
          return (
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
              <Answer a={a} />

              <Scheme a={a} open />
              {openRouterConfigured() && isAnswered(a.type, a.answer) && <AiSuggest attemptId={attempt.id} answerId={a.answerId} />}

              <div className="review-controls">
                {suggestion !== null && <p className="muted">The answer key suggests {suggestion} / {a.maxMarks}.</p>}
                {/* What the boxes showed when the page was loaded (see app/actions/checking.ts). */}
                <input type="hidden" name={`was_mark_${a.answerId}`} defaultValue={shownMark} />
                <input type="hidden" name={`was_feedback_${a.answerId}`} defaultValue={a.feedback ?? ""} />
                <div className="form review-form">
                  <label>
                    Mark for question {i + 1} <span className="muted">(a whole number from 0 to {a.maxMarks})</span>
                    {/* A text box, so the server sees exactly what was typed (a number box would silently send nothing). */}
                    <input
                      type="text"
                      inputMode="numeric"
                      name={`mark_${a.answerId}`}
                      defaultValue={shownMark}
                      className="mark-input"
                      autoComplete="off"
                      data-mark
                    />
                  </label>
                  <label>
                    Feedback for question {i + 1} <span className="muted">(optional, the student will see it)</span>
                    <textarea name={`feedback_${a.answerId}`} rows={2} maxLength={MAX_FEEDBACK_CHARS} defaultValue={a.feedback ?? ""} />
                  </label>
                </div>
              </div>
            </section>
          );
        })}
      </CheckForm>
    </div>
  );
}
