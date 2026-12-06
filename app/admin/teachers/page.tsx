import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { Avatar } from "@/components/Avatar";
import { avatarPropsFor } from "@/lib/avatars-view";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { listTeacherSubjects, listTeachers, type TeacherRow } from "@/lib/admin/teachers";
import { listSubjects } from "@/lib/admin/subjects";
import { formatDate } from "@/lib/format";
import { TeacherStatusButton, TeacherSubjectsForm } from "./TeacherForms";

export const metadata = { title: "Teachers" };

const STATUS_TEXT = { pending: "Waiting", approved: "Approved", rejected: "Rejected", deactivated: "Deactivated" } as const;

/** The words next to each teacher's email. */
function emailBadgeText(verifiedByGoogle: boolean): string {
  return verifiedByGoogle ? "email verified by Google" : "email NOT verified";
}

function Who({ t, avatar }: { t: TeacherRow; avatar: ReturnType<typeof avatarPropsFor> }) {
  return (
    <>
      <td>
        <span className="person">
          <Avatar {...avatar} size="sm" />
          <span>{t.name}</span>
        </span>
        {t.usesGoogle && <span className="muted"> (Google)</span>}
      </td>
      <td>
        {t.email}
        {/* Plain-text proof status: only a Google sign-in proves the email (a password sign-up never does). */}
        <br />
        <span className={`badge ${t.usesGoogle ? "badge-approved" : "badge-rejected"}`}>{emailBadgeText(t.usesGoogle)}</span>
      </td>
    </>
  );
}

// Hakimov ONLY (requireAdmin runs first; every button below calls an action that checks again).
// Waiting teachers first, then approved ones (with the subjects each one checks), then rejected / deactivated ones.
export default async function TeachersPage() {
  const admin = await requireAdmin();
  const [teachers, subjects, ticks, settings] = await Promise.all([listTeachers(), listSubjects(), listTeacherSubjects(), getEffectiveSiteSettings()]); // settings: cached, no query
  const subjectsOf = (teacherId: number) => ticks.filter((x) => x.teacherId === teacherId).map((x) => x.subjectId);
  // A pending teacher has no picture yet, so they show the teacher logo.
  const avatarOf = (t: TeacherRow) => avatarPropsFor(admin, { id: t.id, name: t.name, role: "teacher", avatarVersion: t.avatarVersion }, settings);
  const pending = teachers.filter((t) => t.status === "pending").reverse(); // oldest request first
  const approved = teachers.filter((t) => t.status === "approved");
  const others = teachers.filter((t) => t.status === "rejected" || t.status === "deactivated");

  return (
    <div>
      <p><Link href="/admin">← Admin</Link></p>
      <h1>Teachers</h1>
      <p className="muted">
        Teachers register themselves, but can use nothing until you approve them. An approved teacher sees every class, every
        student and their results, and can add and edit their own questions. Approving or deactivating counts on the
        teacher&apos;s next page load. Tick the subjects each teacher checks: finished tests of a subject go to its teachers,
        and tests of a subject with no teacher come to you.
      </p>

      <div className="card section">
        <h2>Waiting for approval ({pending.length})</h2>
        {pending.length === 0 ? (
          <p className="muted">Nobody is waiting.</p>
        ) : (
          <table className="table">
            <thead>
              <tr><th>Name</th><th>Email</th><th>Teaches</th><th>Registered</th><th>Decision</th></tr>
            </thead>
            <tbody>
              {pending.map((t) => (
                <tr key={t.id}>
                  <Who t={t} avatar={avatarOf(t)} />
                  <td>{t.note ?? <span className="muted">–</span>}</td>
                  <td>{formatDate(t.createdAt)}</td>
                  <td>
                    <div className="row-actions">
                      <TeacherStatusButton teacherId={t.id} name={t.name} kind="approve" emailVerified={t.usesGoogle} />
                      <TeacherStatusButton teacherId={t.id} name={t.name} kind="reject" />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card section">
        <h2>Approved teachers ({approved.length})</h2>
        {approved.length === 0 ? (
          <p className="muted">No approved teachers yet.</p>
        ) : (
          <table className="table">
            <thead>
              <tr><th>Name</th><th>Email</th><th>Approved</th><th>Subjects they check</th><th></th></tr>
            </thead>
            <tbody>
              {approved.map((t) => (
                <tr key={t.id}>
                  <Who t={t} avatar={avatarOf(t)} />
                  <td>{t.changedAt ? formatDate(t.changedAt) : <span className="muted">–</span>}</td>
                  <td><TeacherSubjectsForm teacherId={t.id} name={t.name} subjects={subjects} chosen={subjectsOf(t.id)} /></td>
                  <td><TeacherStatusButton teacherId={t.id} name={t.name} kind="deactivate" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card section">
        <h2>Rejected or deactivated ({others.length})</h2>
        {others.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <table className="table">
            <thead>
              <tr><th>Name</th><th>Email</th><th>Status</th><th>Changed</th><th></th></tr>
            </thead>
            <tbody>
              {others.map((t) => (
                <tr key={t.id}>
                  <Who t={t} avatar={avatarOf(t)} />
                  <td><span className={`badge badge-${t.status}`}>{STATUS_TEXT[t.status]}</span></td>
                  <td>{t.changedAt ? formatDate(t.changedAt) : <span className="muted">–</span>}</td>
                  <td><TeacherStatusButton teacherId={t.id} name={t.name} kind="approve" label="Approve again" emailVerified={t.usesGoogle} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
