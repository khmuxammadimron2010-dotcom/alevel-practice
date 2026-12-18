import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { listSubjectsWithTopics } from "@/lib/admin/subjects";
import { AddSubjectForm, SubjectNameForm, TopicIntroForm } from "./SubjectForms";

// Admin: the subjects questions belong to. Topics are created automatically when
// questions are uploaded or added, so they are only listed here.
export default async function SubjectsPage() {
  await requireAdmin();
  const subjects = await listSubjectsWithTopics();

  return (
    <div>
      <p><Link href="/admin">← Admin</Link></p>
      <h1>Subjects</h1>
      <p className="muted">
        Create a subject here first, then pick it when you upload or add questions.
        Topics appear on their own the first time a question uses them.
      </p>

      <div className="card section">
        <h2>Add a subject</h2>
        <AddSubjectForm />
      </div>

      {subjects.length === 0 ? (
        <div className="card section">
          <p className="muted">No subjects yet. Add your first one above.</p>
        </div>
      ) : (
        subjects.map((s) => (
          <div className="card section" key={s.id}>
            <SubjectNameForm id={s.id} name={s.name} />
            <p className="muted">
              {s.topics.length} topic{s.topics.length === 1 ? "" : "s"} · {s.questions} question{s.questions === 1 ? "" : "s"}
            </p>
            {s.topics.length > 0 && (
              <table className="table">
                <thead><tr><th>Topic</th><th>Questions</th><th>Explanation</th></tr></thead>
                <tbody>
                  {s.topics.map((t) => (
                    <tr key={t.id}>
                      <td>{t.name}</td>
                      <td>{t.questions}</td>
                      <td>
                        <details>
                          <summary>{t.intro ? "Edit" : "Add"}</summary>
                          <TopicIntroForm topicId={t.id} name={t.name} intro={t.intro} />
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ))
      )}
    </div>
  );
}
