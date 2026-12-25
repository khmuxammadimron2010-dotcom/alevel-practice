import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { PROBLEMS_SHOWN, countDrafts, listDrafts, listProblems } from "@/lib/admin/photo-drafts";
import { getSubject } from "@/lib/admin/subjects";
import { DraftList } from "./DraftList";
import { SmallButton } from "./SmallButton";

export const metadata = { title: "Check the typed questions" };

// Hakimov only: every text the AI typed beside its photo. "Use this text" turns it into a text question.
export default async function CheckDraftsPage({ searchParams }: { searchParams: Promise<{ subject?: string }> }) {
  await requireAdmin();
  const { subject: wanted } = await searchParams;
  const subject = wanted && /^[1-9][0-9]{0,8}$/.test(wanted) ? await getSubject(Number(wanted)) : null;
  if (!subject) notFound();

  const [counts, drafts, problems] = await Promise.all([countDrafts(subject.id), listDrafts(subject.id), listProblems(subject.id)]);
  return (
    <div>
      <p><Link href={`/admin/questions/photos?subject=${subject.id}`}>← Photo questions</Link></p>
      <h1>{subject.name}: check the typed questions</h1>
      <p>
        Compare each text with its photo. The AI can make mistakes, above all in formulas, tables and small print. {counts.waiting} waiting
        {counts.waiting > drafts.length ? `, ${drafts.length} on this page` : ""}.
      </p>

      <DraftList
        drafts={drafts.map(({ diagram, ...d }) => ({ ...d, diagram: diagram ? `data:image/png;base64,${Buffer.from(diagram).toString("base64")}` : null }))}
      />

      {problems.length > 0 && (
        <div className="card section">
          <h2>{counts.problems} stay photos</h2>
          {counts.problems > problems.length && <p className="muted">The first {PROBLEMS_SHOWN} are shown.</p>}
          <table className="table">
            <thead>
              <tr><th>Topic</th><th>Question</th><th>Why</th><th></th></tr>
            </thead>
            <tbody>
              {problems.map((p) => (
                <tr key={p.id}>
                  <td>{p.topic}</td>
                  <td><a href={p.imageUrl} target="_blank" rel="noreferrer">{p.source}</a></td>
                  <td>{p.problem}</td>
                  <td><SmallButton id={p.id} what="again" label="Read again" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
