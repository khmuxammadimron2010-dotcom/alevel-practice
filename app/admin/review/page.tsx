import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { Avatar } from "@/components/Avatar";
import { avatarPropsFor } from "@/lib/avatars-view";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { listClassesWithCounts } from "@/lib/admin/classes";
import { MAX_BULK_KEEP, REVIEW_PAGE_SIZE, listReviewAnswers, type ReviewOrder } from "@/lib/admin/review";
import { formatDateTime } from "@/lib/format";
import { Pager } from "../Pager";
import { BULK_FORM_ID, BulkKeepForm } from "./BulkKeepForm";

type SearchParams = { class?: string; order?: string; page?: string };

const shorten = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// Teacher: every answer the AI was not sure about (needs_review), oldest first by default.
// Two quick queries (classes for the filter + one page of answers).
export default async function ReviewPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const staff = await requireStaff();
  const params = await searchParams;

  const classId = Number(params.class) > 0 ? Number(params.class) : undefined;
  const order: ReviewOrder = params.order === "newest" ? "newest" : "oldest";
  const page = Math.max(1, Number(params.page) || 1);

  const [classes, { rows, total }, settings] = await Promise.all([
    listClassesWithCounts(),
    listReviewAnswers({ classId, order, page }),
    getEffectiveSiteSettings(), // cached in memory: no query
  ]);
  const pages = Math.max(1, Math.ceil(total / REVIEW_PAGE_SIZE));

  const pageHref = (p: number) => {
    const qs = new URLSearchParams();
    if (classId) qs.set("class", String(classId));
    if (order !== "oldest") qs.set("order", order);
    qs.set("page", String(p));
    return `/admin/review?${qs.toString()}`;
  };

  return (
    <div>
      <p><Link href="/admin">← Admin</Link></p>
      <h1>Answers needing review</h1>
      <p className="muted">The AI marked these and a teacher has not confirmed them yet (the student already sees the mark, marked as provisional). Open one to see the marking scheme, then change the mark or keep the AI&apos;s mark. Answers the AI was unsure about say why.</p>

      <div className="card section">
        {/* A plain GET form: no JavaScript needed. */}
        <form method="get" className="inline-form">
          <select name="class" defaultValue={classId ? String(classId) : ""} aria-label="Class">
            <option value="">All classes</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>{c.name} ({c.students})</option>
            ))}
          </select>
          <select name="order" defaultValue={order} aria-label="Order">
            <option value="oldest">Oldest first</option>
            <option value="newest">Newest first</option>
          </select>
          <button type="submit" className="btn btn-small">Filter</button>
        </form>
      </div>

      <div className="card section">
        <h2>{total} answer{total === 1 ? "" : "s"} to review</h2>
        {rows.length === 0 ? (
          <p className="muted">{total === 0 ? "Nothing needs review. 🎉" : "No more answers on this page."}</p>
        ) : (
          <>
          <BulkKeepForm max={MAX_BULK_KEEP} />
          <table className="table">
            <thead>
              <tr><th><span className="sr-only">Tick</span></th><th>Student</th><th>Class</th><th>Question</th><th>AI mark</th><th>Note</th><th>Marked</th><th></th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.answerId}>
                  <td>
                    <input type="checkbox" name="answer_id" value={r.answerId} form={BULK_FORM_ID} aria-label={`Keep the AI mark for ${r.studentName}'s answer`} />
                  </td>
                  <td>
                    <span className="person">
                      <Avatar {...avatarPropsFor(staff, { id: r.studentId, name: r.studentName, role: "student", avatarVersion: r.studentAvatarVersion }, settings)} size="sm" />
                      <Link href={`/admin/students/${r.studentId}`}>{r.studentName}</Link>
                    </span>
                  </td>
                  <td>{r.className ?? <span className="muted">none</span>}</td>
                  <td>{shorten(r.questionText, 90)}</td>
                  <td>{r.mark === null ? "–" : `${r.mark} / ${r.maxMarks}`}</td>
                  <td>{r.reviewReason ?? <span className="muted">no reason given</span>}</td>
                  <td>{r.markedAt ? formatDateTime(r.markedAt) : <span className="muted">–</span>}</td>
                  <td><Link href={`/admin/attempts/${r.attemptId}#answer-${r.answerId}`}>Review →</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
          </>
        )}
        <Pager page={page} pages={pages} href={pageHref} />
      </div>
    </div>
  );
}
