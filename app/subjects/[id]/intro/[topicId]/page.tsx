import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStudent } from "@/lib/auth";
import { startTestAction } from "@/app/actions/attempts";
import { getTopicIntro, introParagraphs } from "@/lib/student/topic-intro";

// Student: a quick explanation of the topic, read before the questions start.
export default async function TopicIntroPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; topicId: string }>;
  searchParams: Promise<{ level?: string }>;
}) {
  const user = await requireStudent();
  const { topicId } = await params;
  const { level } = await searchParams;
  const topic = await getTopicIntro(Number(topicId), user.id);
  if (!topic) notFound();
  const lvl = level === "AS" || level === "A2" ? level : "both";

  return (
    <div>
      <p><Link href={`/subjects/${topic.subjectId}`}>← Back to topics</Link></p>
      <h1>{topic.name}</h1>
      <div className="card section">
        <h2>Quick explanation</h2>
        {topic.intro ? introParagraphs(topic.intro).map((p, i) => <p key={i}>{p}</p>) : <p className="muted">No explanation for this topic yet.</p>}
        <p className="muted">You start with the easier questions. When you finish them you can add the next, harder ones.</p>
        <form action={startTestAction}>
          <input type="hidden" name="topic_id" value={topic.topicId} />
          <input type="hidden" name="subject_id" value={topic.subjectId} />
          <input type="hidden" name="level" value={lvl} />
          <input type="hidden" name="seen" value="1" />
          <button type="submit" className="btn">Start the questions</button>
        </form>
      </div>
    </div>
  );
}
