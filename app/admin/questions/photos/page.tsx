import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { PHOTO_PAGE_SIZE, countPhotoQuestions, listPhotoQuestions } from "@/lib/admin/photo-questions";
import { countDrafts, openRouterConfigured } from "@/lib/admin/photo-drafts";
import { Pager } from "../../Pager";
import { PhotoReader } from "./PhotoReader";

export const metadata = { title: "Questions that are still photos" };

// Hakimov only: which questions are still a photo, by subject and topic, the list for one subject, the download, and the button that lets
// the AI type them out (nothing changes for students until the Hakimov uses a text on ./check).
export default async function PhotoQuestionsPage({ searchParams }: { searchParams: Promise<{ subject?: string; page?: string }> }) {
  await requireAdmin();
  const params = await searchParams;
  const topics = await countPhotoQuestions();

  // One line per subject, added up from its topics.
  const subjects = new Map<number, { id: number; name: string; photos: number; diagram: number; total: number }>();
  for (const t of topics) {
    const s = subjects.get(t.subjectId) ?? { id: t.subjectId, name: t.subject, photos: 0, diagram: 0, total: 0 };
    s.photos += t.written + t.choice;
    s.diagram += t.diagram;
    s.total += t.total;
    subjects.set(t.subjectId, s);
  }
  const all = [...subjects.values()];
  const photos = all.reduce((sum, s) => sum + s.photos, 0);

  // Only a subject that really has photo questions can be opened; anything else in the address shows the summary alone.
  const chosen = all.find((s) => String(s.id) === params.subject && s.photos > 0);
  const pages = chosen ? Math.ceil(chosen.photos / PHOTO_PAGE_SIZE) : 1;
  const wanted = Number(params.page);
  const page = Number.isSafeInteger(wanted) && wanted >= 1 ? Math.min(wanted, pages) : 1;
  const rows = chosen ? await listPhotoQuestions(chosen.id, page) : [];
  const drafts = chosen ? await countDrafts(chosen.id) : null;
  const chosenTopics = chosen ? topics.filter((t) => t.subjectId === chosen.id && t.written + t.choice > 0) : [];

  return (
    <div>
      <p><Link href="/admin/questions">← Questions</Link></p>
      <h1>Questions that are still photos</h1>

      <div className="card section">
        <h2>{photos === 0 ? "No photo questions left" : `${photos} photo question${photos === 1 ? "" : "s"} in use`}</h2>
        {all.length === 0 ? (
          <p className="muted">There are no questions yet.</p>
        ) : (
          <table className="table">
            <thead>
              <tr><th>Subject</th><th>Still a photo</th><th>Text with a diagram</th><th>Text only</th><th>All</th><th></th></tr>
            </thead>
            <tbody>
              {all.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td><b>{s.photos}</b></td>
                  <td>{s.diagram}</td>
                  <td>{s.total - s.photos - s.diagram}</td>
                  <td>{s.total}</td>
                  <td>{s.photos > 0 ? <Link href={`/admin/questions/photos?subject=${s.id}`}>Open</Link> : <span className="muted">Done</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted">Retired questions are not counted.</p>
        {photos > 0 && <Download href="/admin/questions/photos/download" label={`Download all ${photos} photos (ZIP)`} />}
      </div>

      {chosen && drafts && (
        <div className="card section">
          <h2>{chosen.name}: turn photos into text</h2>
          {openRouterConfigured() ? (
            <PhotoReader key={chosen.id} subjectId={chosen.id} unread={drafts.unread} waiting={drafts.waiting} problems={drafts.problems} />
          ) : (
            <p className="muted">The AI is not set up on this website: the setting OPENROUTER_API_KEY is missing.</p>
          )}
          <h3>Keep a copy</h3>
          <Download href={`/admin/questions/photos/download?subject=${chosen.id}`} label={`Download the ${chosen.photos} ${chosen.name} photos (ZIP)`} />
        </div>
      )}

      {chosen && (
        <div className="card section">
          <h2>{chosen.name}: by topic</h2>
          <table className="table">
            <thead>
              <tr><th>Topic</th><th>Level</th><th>Written questions</th><th>Multiple choice</th></tr>
            </thead>
            <tbody>
              {chosenTopics.map((t) => (
                <tr key={`${t.topicId}-${t.level}`}>
                  <td>{t.topic}</td>
                  <td>{t.level}</td>
                  <td>{t.written}</td>
                  <td>{t.choice}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {chosen && (
        <div className="card section">
          <h2>{chosen.name}: every photo question</h2>
          <table className="table">
            <thead>
              <tr><th>Topic</th><th>Level</th><th>Question</th><th>Kind</th><th>Marks</th><th></th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.topic}</td>
                  <td>{r.level}</td>
                  <td>{r.source}</td>
                  <td>{r.type === "pic_mcq" ? "Multiple choice" : "Written"}</td>
                  <td>{r.maxMarks}</td>
                  <td>
                    <a href={r.imageUrl} target="_blank" rel="noreferrer">See photo</a>{" "}
                    <Link href={`/admin/questions/${r.id}/edit`}>Edit</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager page={page} pages={pages} href={(p) => `/admin/questions/photos?subject=${chosen.id}&page=${p}`} />
        </div>
      )}
    </div>
  );
}

/** A plain link (never prefetched). The file holds the answers, so say so. */
function Download({ href, label }: { href: string; label: string }) {
  return (
    <div className="toolbar">
      <a className="btn btn-ghost" href={href} download>{label}</a>
      <span className="muted">The marking schemes are inside. Do not give this file to students.</span>
    </div>
  );
}
