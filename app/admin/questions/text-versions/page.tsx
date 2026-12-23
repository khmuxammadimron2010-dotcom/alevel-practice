import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { listSubjects } from "@/lib/admin/subjects";
import { TextVersionsForm } from "./TextVersionsForm";

export const metadata = { title: "Turn picture questions into text" };

// Hakimov only: replace picture questions (topical pack) with text versions from a text pack file.
export default async function TextVersionsPage() {
  await requireAdmin();
  const subjects = await listSubjects();
  return (
    <div>
      <p><Link href="/admin/questions">← Questions</Link></p>
      <h1>Turn picture questions into text</h1>

      <div className="card section">
        <h2>What this does</h2>
        <ul>
          <li>Every picture question that is in the file gets a <b>text version</b>: same topic, same parts, same marks.</li>
          <li>If the question has a diagram, only the diagram is a picture, on top of the question.</li>
          <li>The picture question is retired: new tests use the text version. <b>Nothing is deleted</b>, and old tests and marks stay.</li>
          <li>To go back, press <i>Restore all</i> on the Questions page. The picture questions return and the text versions are retired.</li>
        </ul>
      </div>

      <div className="card section">
        <h2>Choose the subject and the file</h2>
        <TextVersionsForm subjects={subjects.map((s) => ({ id: s.id, name: s.name }))} />
      </div>
    </div>
  );
}
