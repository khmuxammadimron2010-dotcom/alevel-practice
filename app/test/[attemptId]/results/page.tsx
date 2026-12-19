import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireStudent } from "@/lib/auth";
import { getResultsForUser, type ResultRow } from "@/lib/student/attempts";
import { describeFillAnswer, describeMatchAnswer, isAnswered, splitBlankText } from "@/lib/question-answer";
import { teachersMarkEverything } from "@/lib/teacher-checking";
import { ResultsPoller } from "./ResultsPoller";

// Student: the marks of one finished test. When teachers check the tests, the page shows the student's own answers and
// "Waiting for your teacher" until the whole test has been checked (no mark or comment before that). With automatic
// marking, MCQ and short answers are marked at once and long answers say "marking in progress".
// Only the student's OWN attempt can be opened (someone else's = 404). The marking scheme
// and the correct answers are never shown.
function answerText(r: ResultRow): string {
  if (r.answer.trim() === "") return "No answer";
  if (r.type === "mcq" || r.type === "pic_mcq") return r.options?.[Number(r.answer)] ?? "No answer";
  return r.answer;
}

/**
 * The student's own entries for a fill_blank / match question, one line each ("1. Pa", "Item 2 (Energy) → C. joule").
 * Only what the student typed or chose: no ticks per blank, no accepted answers, no correct pairs. Bad saved text never throws.
 */
function entryLines(r: ResultRow): string[] {
  if (!isAnswered(r.type, r.answer)) return [];
  return r.type === "fill_blank" ? describeFillAnswer(r.answer, r.blankCount) : describeMatchAnswer(r.answer, r.items, r.options);
}

/** The question text for the results: a fill_blank text shows its blanks as ______ instead of {{1}}. */
function questionText(r: ResultRow): string {
  if (r.type !== "fill_blank") return r.text;
  return splitBlankText(r.text, r.blankCount ?? 0)
    .map((part) => (part.kind === "text" ? part.text : `(${part.index + 1}) ______`))
    .join("");
}

export default async function ResultsPage({ params }: { params: Promise<{ attemptId: string }> }) {
  const user = await requireStudent();
  const attemptId = Number((await params).attemptId);
  if (!Number.isInteger(attemptId) || attemptId < 1) notFound();

  const results = await getResultsForUser(attemptId, user.id);
  if (!results) notFound();
  const { attempt, rows } = results;
  if (attempt.status === "in_progress") redirect(`/test/${attemptId}`); // not finished yet

  const done = attempt.status === "done";
  const teacherChecks = teachersMarkEverything();
  const pendingText = teacherChecks ? "Waiting for your teacher" : "Marking in progress…";
  const waiting = rows.filter((r) => r.mark === null).length;
  // Marks that are already known (instant marking), and what they are out of.
  const known = rows.filter((r) => r.mark !== null);
  const knownMarks = known.reduce((sum, r) => sum + (r.mark ?? 0), 0);
  const knownMax = known.reduce((sum, r) => sum + r.maxMarks, 0);

  return (
    <div>
      <p><Link href="/dashboard">← My tests</Link> · <Link href="/history">All my tests</Link></p>
      <h1>
        {attempt.subject}
        {attempt.topic ? ` - ${attempt.topic}` : ""} <span className="muted">({attempt.level ?? "AS + A2"})</span>
      </h1>

      <div className="card section">
        {done && attempt.totalMark !== null && attempt.maxTotal ? (
          <>
            <h2>Your score</h2>
            <p className="big-score">
              {attempt.totalMark} / {attempt.maxTotal}{" "}
              <span className="muted">({Math.round((100 * attempt.totalMark) / attempt.maxTotal)}%)</span>
            </p>
          </>
        ) : teacherChecks ? (
          <>
            <h2 className="pulse">Waiting for your teacher</h2>
            <p>You have handed in this test. Your teacher will check every answer.</p>
            <p className="muted">
              Your score and your teacher&apos;s comments will appear here when the whole test has been checked. Your own
              answers are shown below.
            </p>
          </>
        ) : (
          <>
            <h2 className="pulse">Marking in progress</h2>
            <p>
              Marked so far: <strong>{knownMarks} / {knownMax}</strong> (multiple choice and short answers are marked
              straight away, and a question you left blank counts 0).
              {waiting > 0 && ` ${waiting} written answer${waiting === 1 ? " is" : "s are"} still being marked.`}
            </p>
            <p className="muted">Your final score will appear here when everything is marked.</p>
          </>
        )}
        <ResultsPoller attemptId={attempt.id} status={attempt.status} />
      </div>

      {rows.map((r, i) => (
        <section className="card question" key={r.questionId}>
          <div className="q-head">
            <strong>Question {i + 1}</strong>
            <span className="muted">{r.maxMarks} mark{r.maxMarks === 1 ? "" : "s"}</span>
          </div>
          <p className="q-text">{questionText(r)}</p>
          {r.imageUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={r.imageUrl} alt="Picture for this question" className="q-image" loading="lazy" />
          )}
          <p><span className="muted">Your answer:</span></p>
          {r.type === "fill_blank" || r.type === "match" ? (
            entryLines(r).length === 0 ? (
              <p className="your-answer">No answer</p>
            ) : (
              <ul className="qt-entries">
                {entryLines(r).map((line, k) => (
                  <li key={k}>{line}</li>
                ))}
              </ul>
            )
          ) : (
            <p className="your-answer">{answerText(r)}</p>
          )}

          {r.mark === null ? (
            <p className="result-pending">{pendingText}</p>
          ) : (
            <p className={r.mark === r.maxMarks ? "result-good" : r.mark === 0 ? "result-bad" : "result-part"}>
              {r.mark === r.maxMarks ? "✓ Correct" : r.mark === 0 ? "✗ Wrong" : "◐ Partly correct"} · {r.mark} / {r.maxMarks}
              {r.needsReview && (
                <>
                  <span className="badge badge-provisional">provisional</span>
                  <span className="muted">your teacher will check this mark</span>
                </>
              )}
            </p>
          )}
          {r.feedback && <p className="feedback">{r.feedback}</p>}
        </section>
      ))}
    </div>
  );
}
