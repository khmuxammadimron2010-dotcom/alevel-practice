import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { PAGE_SIZE, listQuestions, listSubjectsAndTopics } from "@/lib/admin/questions";
import { QUESTION_TYPES } from "@/lib/admin/question-validation";
import { listAssignableTeachers, listOwnerOptions } from "@/lib/admin/question-owners";
import { countRetired } from "@/lib/admin/question-retire";
import { Pager } from "../Pager";
import { AssignBox } from "./AssignBox";
import { RetireBox } from "./RetireBox";
import { RetireRowButton } from "./RetireRowButton";

type SearchParams = { subject?: string; topic?: string; level?: string; type?: string; q?: string; owner?: string; retired?: string; page?: string };

// Staff: list of all questions, with filters and an Owner column. Upload / add / edit start from here. A teacher can edit only the
// questions they own; the Hakimov can edit all of them and also gets the "Assign questions" box (the action checks again).
// Everyone sees which questions are retired; only the Hakimov gets Retire / Restore and the "replace picture questions" box.
export default async function QuestionsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const staff = await requireStaff();
  const isAdmin = staff.role === "admin";
  const params = await searchParams;

  const subjectId = Number(params.subject) > 0 ? Number(params.subject) : undefined;
  const topicId = Number(params.topic) > 0 ? Number(params.topic) : undefined;
  const level = params.level === "AS" || params.level === "A2" ? params.level : undefined;
  const type = ([...QUESTION_TYPES, "pic_mcq"] as const).find((t) => t === params.type); // pic_mcq (picture multiple choice) comes only from the pack importer
  const search = (params.q ?? "").trim().slice(0, 100) || undefined;
  const ownerId = params.owner === "none" ? "none" : Number(params.owner) > 0 ? Number(params.owner) : undefined;
  const retired = params.retired === "active" || params.retired === "retired" ? params.retired : undefined;
  const page = Math.max(1, Number(params.page) || 1);

  const [{ rows, total }, { subjects, topics }, owners, teachers] = await Promise.all([
    listQuestions({ subjectId, topicId, level, type, search, ownerId, retired, page }),
    listSubjectsAndTopics(),
    listOwnerOptions(),
    isAdmin ? listAssignableTeachers() : Promise.resolve([]),
  ]);
  // How many are retired in each subject, for the Hakimov's box (the school has only a few subjects).
  const retireSubjects = isAdmin ? await Promise.all(subjects.map(async (s) => ({ ...s, retired: await countRetired(s.id) }))) : [];
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = Boolean(subjectId || topicId || level || type || search || ownerId || retired);
  // A short description of the current filters, for the assign box ("Physics / Motion, AS").
  const filterText = [
    subjects.find((s) => s.id === subjectId)?.name,
    topics.find((t) => t.topicId === topicId)?.topic,
    level,
    type,
    search ? `"${search}"` : undefined,
    ownerId === "none" ? "no owner" : owners.find((o) => o.id === ownerId)?.name,
    retired === "active" ? "in use" : retired,
  ].filter(Boolean).join(", ");

  // Previous / next links keep the current filters.
  const pageHref = (p: number) => {
    const qs = new URLSearchParams();
    if (subjectId) qs.set("subject", String(subjectId));
    if (topicId) qs.set("topic", String(topicId));
    if (level) qs.set("level", level);
    if (type) qs.set("type", type);
    if (search) qs.set("q", search);
    if (ownerId) qs.set("owner", String(ownerId));
    if (retired) qs.set("retired", retired);
    qs.set("page", String(p));
    return `/admin/questions?${qs.toString()}`;
  };

  return (
    <div>
      <p><Link href="/admin">← {isAdmin ? "Admin" : "Dashboard"}</Link></p>
      <h1>Questions</h1>
      <div className="toolbar">
        <Link href="/admin/questions/upload" className="btn">Upload CSV</Link>
        {isAdmin && <Link href="/admin/questions/import-pack" className="btn btn-ghost">Import topical pack (pictures)</Link>}
        {isAdmin && <Link href="/admin/questions/text-versions" className="btn btn-ghost">Turn picture questions into text</Link>}
        {isAdmin && <Link href="/admin/questions/photos" className="btn btn-ghost">What is still a photo</Link>}
        {isAdmin && <Link href="/admin/questions/import-picture-mcq" className="btn btn-ghost">Import picture multiple choice</Link>}
        <Link href="/admin/questions/new" className="btn btn-ghost">Add one question</Link>
        {isAdmin && <Link href="/admin/subjects" className="btn btn-ghost">Subjects</Link>}
      </div>

      <div className="card section">
        {/* A plain GET form: no JavaScript needed. */}
        <form method="get" className="inline-form">
          <select name="subject" defaultValue={subjectId ? String(subjectId) : ""} aria-label="Subject">
            <option value="">All subjects</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
          <select name="topic" defaultValue={topicId ? String(topicId) : ""} aria-label="Topic">
            <option value="">All topics</option>
            {subjects.map((s) => (
              <optgroup key={s.id} label={s.name}>
                {topics.filter((t) => t.subjectId === s.id).map((t) => (
                  <option key={t.topicId} value={t.topicId}>{t.topic}</option>
                ))}
              </optgroup>
            ))}
          </select>
          <select name="level" defaultValue={level ?? ""} aria-label="Level">
            <option value="">AS and A2</option>
            <option value="AS">AS</option>
            <option value="A2">A2</option>
          </select>
          <select name="type" defaultValue={type ?? ""} aria-label="Type">
            <option value="">All types</option>
            <option value="long">long</option>
            <option value="short">short</option>
            <option value="mcq">mcq</option>
            <option value="fill_blank">fill_blank</option>
            <option value="match">match</option>
            <option value="pic_mcq">picture multiple choice</option>
          </select>
          <select name="owner" defaultValue={ownerId ? String(ownerId) : ""} aria-label="Owner">
            <option value="">Any owner</option>
            <option value="none">No owner</option>
            {owners.map((o) => (
              <option key={o.id} value={o.id}>{o.name}{o.id === staff.id ? " (you)" : ""}</option>
            ))}
          </select>
          <select name="retired" defaultValue={retired ?? ""} aria-label="Retired or in use">
            <option value="">All (in use and retired)</option>
            <option value="active">In use</option>
            <option value="retired">Retired</option>
          </select>
          <input type="text" name="q" defaultValue={search ?? ""} placeholder="Search question text" maxLength={100} />
          <button type="submit" className="btn btn-small">Filter</button>
        </form>
      </div>

      {isAdmin && (
        <div className="card section">
          <AssignBox
            teachers={teachers}
            filters={{ subject: subjectId ? String(subjectId) : "", topic: topicId ? String(topicId) : "", level: level ?? "", type: type ?? "", q: search ?? "", owner: ownerId ? String(ownerId) : "", retired: retired ?? "" }}
            filterText={filterText}
            filteredTotal={total}
          />
        </div>
      )}

      {isAdmin && (
        <div className="card section">
          <RetireBox subjects={retireSubjects} />
        </div>
      )}

      <div className="card section">
        <h2>{total} question{total === 1 ? "" : "s"}</h2>
        {rows.length === 0 ? (
          <p className="muted">
            {filtered ? "No questions match these filters." : "No questions yet. Upload a CSV or add one question to get started."}
          </p>
        ) : (
          <table className="table">
            <thead>
              <tr><th>Subject / topic</th><th>Level</th><th>Type</th><th>Marks</th><th>Question</th><th>Owner</th><th></th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.subject} / {r.topic}</td>
                  <td>{r.level}</td>
                  <td>{r.type}</td>
                  <td>{r.maxMarks}</td>
                  <td>
                    {r.retiredAt && <span className="badge badge-retired">Retired</span>}
                    {r.text.length > 140 ? `${r.text.slice(0, 140)}…` : r.text}
                  </td>
                  <td>{r.ownerName ? `${r.ownerName}${r.ownerId === staff.id ? " (you)" : ""}` : <span className="muted">No owner</span>}</td>
                  {/* The Hakimov edits everything; a teacher only the questions they own. */}
                  <td>
                    {isAdmin || r.ownerId === staff.id ? <Link href={`/admin/questions/${r.id}/edit`}>Edit</Link> : <span className="muted">View only</span>}
                    {isAdmin && <RetireRowButton id={r.id} retired={Boolean(r.retiredAt)} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Pager page={page} pages={pages} href={pageHref} />
      </div>
    </div>
  );
}
