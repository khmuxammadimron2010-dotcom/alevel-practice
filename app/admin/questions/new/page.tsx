import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { createQuestionAction } from "@/app/actions/questions";
import { listTopics, topicsBySubject } from "@/lib/admin/questions";
import { listSubjects } from "@/lib/admin/subjects";
import { QuestionForm } from "../QuestionForm";

// Admin: add a single question (for bulk adding, use the CSV upload).
export default async function NewQuestionPage() {
  await requireStaff();
  const [subjects, topics] = await Promise.all([listSubjects(), listTopics()]);

  return (
    <div>
      <p><Link href="/admin/questions">← Questions</Link></p>
      <h1>Add a question</h1>
      <div className="card">
        {subjects.length === 0 ? (
          <p>
            There are no subjects yet. <Link href="/admin/subjects">Add a subject first</Link>, then come back here.
          </p>
        ) : (
          <QuestionForm
            action={createQuestionAction}
            initial={{}}
            submitLabel="Add question"
            subjects={subjects}
            topicsBySubject={topicsBySubject(topics)}
          />
        )}
      </div>
    </div>
  );
}
