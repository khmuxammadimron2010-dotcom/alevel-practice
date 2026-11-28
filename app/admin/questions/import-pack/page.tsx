import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { listSubjects } from "@/lib/admin/subjects";
import { PackUploadForm } from "./PackUploadForm";

// Admin: import a "topical pack": past-paper questions that exist as pictures, together with the
// official mark scheme pictures. (For questions you type or paste as text, use the CSV upload.)
export default async function ImportPackPage() {
  await requireAdmin();
  const subjects = await listSubjects();

  return (
    <div>
      <p><Link href="/admin/questions">← Questions</Link></p>
      <h1>Import a topical pack</h1>

      <div className="card section">
        <h2>What this does</h2>
        <ul>
          <li>Reads the pack file (for example <code>9618_P1_Topical_Practice.html</code>).</li>
          <li>Each question becomes a <b>long</b> question: students see the question as a picture and type their answer.</li>
          <li>Each subtopic (such as <i>1.1 Data representation</i>) becomes a topic of the subject you choose.</li>
          <li>The official mark scheme pictures are saved with the questions. <b>Students never see them.</b></li>
          <li>Every question is checked first. If anything is wrong, <b>nothing</b> is imported.</li>
          <li>Uploading the same file again <b>updates</b> the questions instead of making copies.</li>
        </ul>
      </div>

      <div className="card section">
        <h2>Choose the subject, the level and the file</h2>
        {subjects.length === 0 ? (
          <p className="error">
            There are no subjects yet. <Link href="/admin/subjects">Add a subject first</Link> (for example
            &quot;Computer Science&quot;), then come back here.
          </p>
        ) : (
          <PackUploadForm subjects={subjects} />
        )}
      </div>
    </div>
  );
}
