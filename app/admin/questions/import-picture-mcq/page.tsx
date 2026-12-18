import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { listSubjects } from "@/lib/admin/subjects";
import { PictureMcqUploadForm } from "./PictureMcqUploadForm";

// Admin (the Hakimov only): import a "picture multiple-choice pack": past-paper multiple-choice questions that exist as pictures,
// together with the correct letters. The pack file is made on your computer by scripts\make_picture_mcq_pack.py (see the README).
export default async function ImportPictureMcqPage() {
  await requireAdmin();
  const subjects = await listSubjects();

  return (
    <div>
      <p><Link href="/admin/questions">← Questions</Link></p>
      <h1>Import picture multiple-choice questions</h1>

      <div className="card section">
        <h2>What this does</h2>
        <ul>
          <li>Reads a <code>.pack.json</code> file made by the script <code>scripts\make_picture_mcq_pack.py</code> (one topic per file).</li>
          <li>Each question becomes a <b>picture multiple-choice</b> question: students see the picture and tap <b>A, B, C or D</b>.</li>
          <li>Each question is worth <b>1 mark</b> and is <b>marked at once</b> when the student finishes the test.</li>
          <li>The correct letters are saved on the teacher side only. <b>Students never see them.</b></li>
          <li>Topic and level come from the file (for example <i>3 Enzymes</i>, AS). Topics that do not exist yet are created.</li>
          <li>Every question and picture is checked first. If anything is wrong, <b>nothing</b> is imported.</li>
          <li>Uploading the same file again <b>updates</b> the questions instead of making copies.</li>
          <li>&quot;Check the file&quot; tries everything and saves nothing. Use it first.</li>
        </ul>
      </div>

      <div className="card section">
        <h2>Choose the subject and the file</h2>
        {subjects.length === 0 ? (
          <p className="error">
            There are no subjects yet. <Link href="/admin/subjects">Add a subject first</Link> (for example &quot;Biology&quot;), then come back here.
          </p>
        ) : (
          <PictureMcqUploadForm subjects={subjects} />
        )}
      </div>
    </div>
  );
}
