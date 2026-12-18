import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireStudent } from "@/lib/auth";
import { addMoreQuestionsAction, restartTestAction } from "@/app/actions/attempts";
import { getTestForUser } from "@/lib/student/attempts";
import { teachersMarkEverything } from "@/lib/teacher-checking";
import { TestForm } from "./TestForm";
import { TestGuard } from "./TestGuard";

// Student: take a test. Only the student's OWN attempt can be opened; someone else's looks
// exactly like one that does not exist (404). A finished attempt can't be edited: it goes to the results.
export default async function TestPage({
  params,
  searchParams,
}: {
  params: Promise<{ attemptId: string }>;
  searchParams: Promise<{ resumed?: string; restarted?: string; restart?: string }>;
}) {
  const user = await requireStudent();
  const attemptId = Number((await params).attemptId);
  if (!Number.isInteger(attemptId) || attemptId < 1) notFound();

  const test = await getTestForUser(attemptId, user.id);
  if (!test) notFound();
  if (test.attempt.status !== "in_progress") redirect(`/test/${attemptId}/results`);

  const { resumed, restarted, restart } = await searchParams;
  const { attempt } = test;

  return (
    <div>
      <p><Link href="/dashboard">← Leave (your answers are saved)</Link></p>
      <h1>
        {attempt.subject}
        {attempt.topic ? ` - ${attempt.topic}` : ""} <span className="muted">({attempt.level ?? "AS + A2"})</span>
      </h1>
      {resumed === "1" && attempt.replacedCount === 0 && (
        <p className="success" role="status">You already had this test open, so you are carrying on where you stopped.</p>
      )}
      {restarted === "1" && (
        <p className="success" role="status">This is a fresh test with the new questions.</p>
      )}
      {attempt.replacedCount > 0 && (
        // Some questions of this unfinished test were replaced (e.g. picture questions now have text versions).
        <div className="notice-amber" role="status">
          <p>
            This test has new versions of {attempt.replacedCount === 1 ? "1 question" : `${attempt.replacedCount} questions`}.
            Start again to get the new questions. What you have written in this test so far will not be kept.
          </p>
          {restart === "busy" && <p>Please wait a moment and try again.</p>}
          <form action={restartTestAction}>
            <input type="hidden" name="attempt_id" value={attempt.id} />
            <button type="submit">Start again with the new questions</button>
          </form>
        </div>
      )}
      {attempt.nextTier !== null && (
        <form action={addMoreQuestionsAction} className="card section">
          <input type="hidden" name="attempt_id" value={attempt.id} />
          <p className="muted">Finished these? You can add the next {attempt.nextTier === 2 ? "medium" : "harder"} questions to this test.</p>
          <button type="submit" className="btn btn-small btn-ghost">Add {attempt.nextTier === 2 ? "medium" : "harder"} questions</button>
        </form>
      )}
      <div className="test-guarded">
        <TestGuard />
        <TestForm attemptId={attempt.id} questions={test.questions} teacherChecks={teachersMarkEverything()} />
      </div>
    </div>
  );
}
