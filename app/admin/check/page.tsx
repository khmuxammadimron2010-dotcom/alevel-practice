import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { Avatar } from "@/components/Avatar";
import { avatarPropsFor } from "@/lib/avatars-view";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { teachersMarkEverything } from "@/lib/teacher-checking";
import { CHECK_PAGE_SIZE, getCheckAccess, getCheckingSummary, listMySubjects, listTestsToCheck, parseCheckId } from "@/lib/admin/checking";
import { formatDateTime } from "@/lib/format";
import { Pager } from "../Pager";

export const metadata = { title: "Tests to check" };

type SearchParams = { show?: string; page?: string; sent?: string };

// Staff: the finished tests that wait for a teacher, oldest first. A teacher sees only the subjects ticked for them;
// the Hakimov sees by default the subjects that have no approved teacher, or all waiting tests with ?show=all.
export default async function CheckListPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const staff = await requireStaff();
  const params = await searchParams;
  const isAdmin = staff.role === "admin";
  const all = isAdmin && params.show === "all";
  const page = Math.min(parseCheckId(params.page) ?? 1, 100_000);
  const sentId = parseCheckId(params.sent);

  if (!teachersMarkEverything()) {
    return (
      <div>
        <p><Link href="/admin">← Admin</Link></p>
        <h1>Tests to check</h1>
        <p className="muted">Automatic marking is switched on, so no test waits for a teacher.</p>
      </div>
    );
  }

  const [{ rows, total }, summary, subjects, settings, sentAccess] = await Promise.all([
    listTestsToCheck(staff, { all, page }),
    getCheckingSummary(staff.id),
    isAdmin ? Promise.resolve([]) : listMySubjects(staff.id),
    getEffectiveSiteSettings(), // cached in memory: no query
    sentId ? getCheckAccess(staff.id, sentId) : null,
  ]);
  // ?sent= comes from the address bar: only say "sent" for a test that really is done and that this person may check.
  const sent = sentAccess?.state === "done" ? sentId : null;
  const pages = Math.max(1, Math.ceil(total / CHECK_PAGE_SIZE));
  const noSubjects = !isAdmin && subjects.length === 0;

  const pageHref = (p: number) => `/admin/check?${all ? "show=all&" : ""}page=${p}`;

  return (
    <div>
      <p><Link href="/admin">← Admin</Link></p>
      <h1>Tests to check</h1>
      {sent && (
        <p className="success" role="status">
          Done: the marks were sent to the student. <Link href={`/admin/attempts/${sent}`}>Open that test →</Link>
        </p>
      )}
      <p className="muted">
        {isAdmin
          ? "Students see nothing until a whole test has been checked. A subject with no approved teacher is yours to check."
          : "Students see nothing until a whole test has been checked. Whoever finishes checking a test first marks it."}
      </p>
      {!isAdmin && subjects.length > 0 && <p className="muted">Your subjects: {subjects.map((s) => s.name).join(", ")}</p>}

      {isAdmin && (
        <div className="toolbar">
          <Link href="/admin/check" className={all ? "btn btn-small btn-ghost" : "btn btn-small"} aria-current={all ? undefined : "page"}>
            Subjects with no teacher ({summary.noTeacher})
          </Link>
          <Link href="/admin/check?show=all" className={all ? "btn btn-small" : "btn btn-small btn-ghost"} aria-current={all ? "page" : undefined}>
            All waiting tests ({summary.waiting})
          </Link>
        </div>
      )}

      {noSubjects ? (
        <div className="card section">
          <h2>No subjects yet</h2>
          <p className="muted">Ask the school office to choose your subjects.</p>
        </div>
      ) : (
        <div className="card section">
          <h2>{total} test{total === 1 ? "" : "s"} waiting</h2>
          {rows.length === 0 ? (
            <p className="muted">{total === 0 ? "Nothing is waiting for you." : "No more tests on this page."}</p>
          ) : (
            <table className="table">
              <thead>
                <tr><th>Open</th><th>Student</th><th>Class</th><th>Subject</th><th>Topic</th><th>Level</th><th>Finished / sent</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.attemptId}>
                    {/* First, so it is on screen on a phone, where a wide table scrolls sideways. */}
                    <td className="ck-open"><Link href={`/admin/check/${r.attemptId}`}>Check →</Link></td>
                    <td>
                      <span className="person">
                        <Avatar {...avatarPropsFor(staff, { id: r.studentId, name: r.studentName, role: "student", avatarVersion: r.studentAvatarVersion }, settings)} size="sm" />
                        <Link href={`/admin/students/${r.studentId}`}>{r.studentName}</Link>
                      </span>
                    </td>
                    <td>{r.className ?? <span className="muted">none</span>}</td>
                    <td>{r.subject}</td>
                    <td>{r.topic ?? <span className="muted">all topics</span>}</td>
                    <td>{r.level ?? "AS + A2"}</td>
                    <td>
                      {r.inProgress ? <span className="muted">Still working · answers sent </span> : null}
                      {r.finishedAt ? formatDateTime(r.finishedAt) : <span className="muted">–</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Pager page={page} pages={pages} href={pageHref} />
        </div>
      )}
    </div>
  );
}
