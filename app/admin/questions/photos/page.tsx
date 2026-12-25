import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { PHOTO_PAGE_SIZE, countPhotoQuestions, listPhotoQuestions } from "@/lib/admin/photo-questions";
import { Pager } from "../../Pager";

export const metadata = { title: "Questions that are still photos" };

// Hakimov only, read-only: which questions are still a photo, by subject and topic, and the list for one subject.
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
                  <td>{s.photos > 0 ? <Link href={`/admin/questions/photos?subject=${s.id}`}>Show the list</Link> : <span className="muted">Done</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted">Retired questions are not counted.</p>
      </div>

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
