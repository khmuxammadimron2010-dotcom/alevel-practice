import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { updateQuestionAction } from "@/app/actions/questions";
import { getQuestionForEdit, getQuestionOwner, hasSchemeImage, listSubjectsAndTopics, topicsBySubject } from "@/lib/admin/questions";
import { QuestionForm } from "../../QuestionForm";

// Staff: edit one question and its marking scheme. The Hakimov can edit any question; a teacher only the questions they own
// (someone else's question is "not found" for a teacher; the save action checks again).
export default async function EditQuestionPage({ params }: { params: Promise<{ id: string }> }) {
  const staff = await requireStaff();
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id < 1) notFound();
  const owner = await getQuestionOwner(id);
  if (!owner || (staff.role !== "admin" && owner.ownerId !== staff.id)) notFound();

  const [question, { subjects, topics }, schemeIsImage] = await Promise.all([
    getQuestionForEdit(id),
    listSubjectsAndTopics(),
    hasSchemeImage(id),
  ]);
  if (!question) notFound();

  return (
    <div>
      <p><Link href="/admin/questions">← Questions</Link></p>
      <h1>Edit question #{id}</h1>
      <p className="muted">Hakimov: {owner.ownerName ?? "no owner"}</p>

      {/* Picture questions (imported topical packs): show both pictures so the teacher can check them. */}
      {question.image_url && (
        <div className="card section">
          <h2>The question as students see it</h2>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={question.image_url} alt="The question picture" className="q-image" />
        </div>
      )}
      {schemeIsImage && (
        <div className="card section">
          <h2>Official mark scheme (picture, teacher only)</h2>
          <p className="muted">
            This question&apos;s mark scheme is this picture, so the marking scheme box below can stay empty. If you
            type scheme points there as well, both are kept.
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/admin/questions/${id}/scheme-image`} alt="The official mark scheme picture" className="q-image" />
        </div>
      )}

      {question.type === "pic_mcq" ? (
        <div className="card section">
          <h2>Picture multiple choice</h2>
          <p>
            This question is a picture with the answers A, B, C and D, worth 1 mark. It is changed only by importing its pack again
            (<Link href="/admin/questions/import-picture-mcq">Import picture multiple choice</Link>), so its picture and correct letter always stay together.
          </p>
        </div>
      ) : (
      <div className="card">
        <QuestionForm
          action={updateQuestionAction}
          initial={question}
          questionId={id}
          submitLabel="Save changes"
          subjects={subjects}
          topicsBySubject={topicsBySubject(topics)}
        />
      </div>
      )}
    </div>
  );
}
