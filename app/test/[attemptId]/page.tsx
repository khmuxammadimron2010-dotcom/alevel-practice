import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireStudent } from "@/lib/auth";
import { getTestForUser } from "@/lib/student/attempts";
import { TestForm } from "./TestForm";

// Student: take a test. Only the student's OWN attempt can be opened; someone else's looks
// exactly like one that does not exist (404). A finished attempt can't be edited: it goes to the results.
export default async function TestPage({
  params,
  searchParams,
}: {
  params: Promise<{ attemptId: string }>;
  searchParams: Promise<{ resumed?: string }>;
}) {
  const user = await requireStudent();
  const attemptId = Number((await params).attemptId);
  if (!Number.isInteger(attemptId) || attemptId < 1) notFound();

  const test = await getTestForUser(attemptId, user.id);
  if (!test) notFound();
  if (test.attempt.status !== "in_progress") redirect(`/test/${attemptId}/results`);

  const { resumed } = await searchParams;
  const { attempt } = test;

  return (
    <div>
      <p><Link href="/dashboard">← Leave (your answers are saved)</Link></p>
      <h1>
        {attempt.subject}
        {attempt.topic ? ` - ${attempt.topic}` : ""} <span className="muted">({attempt.level ?? "AS + A2"})</span>
      </h1>
      {resumed === "1" && (
        <p className="success" role="status">You already had this test open, so you are carrying on where you stopped.</p>
      )}
      <TestForm attemptId={attempt.id} questions={test.questions} />
    </div>
  );
}
