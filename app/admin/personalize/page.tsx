import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { Avatar } from "@/components/Avatar";
import { avatarPropsFor } from "@/lib/avatars";
import { getSiteSettings, getSiteSettingsAudit, schoolPhotoAvailable, type SiteSettingsAuditRow } from "@/lib/site-settings-server";
import { PersonalizeForm } from "./PersonalizeForm";

export const metadata = { title: "Personalize your website" };

/** The audit action in plain words (the summary itself is never shown: it may hold ids and counts). */
function actionText(row: SiteSettingsAuditRow): string {
  switch (row.action) {
    case "save": return "saved the settings";
    case "reset": return "reset everything to the default look";
    case "upload": return "uploaded a picture";
    case "avatar-add": return "added a picture";
    case "avatar-remove": return "removed a picture";
    case "avatar-switches": return "changed the picture switches";
    case "role-logo": return row.summary.role === "teacher" ? "changed the teacher logo" : "changed the student logo";
    default: return "changed a setting";
  }
}

// Hakimov ONLY (requireAdmin runs first; teachers and students never reach this page). The form saves through
// app/actions/personalize.ts and uploads pictures through ./upload/route.ts, which both check requireAdmin again.
export default async function PersonalizePage() {
  const admin = await requireAdmin();
  const settings = await getSiteSettings(); // the SAVED settings (not the "effective" ones), so the form shows what was chosen
  const history = await getSiteSettingsAudit(15);

  return (
    <div className="pz-page">
      <p className="muted">
        <Link href="/admin">← Dashboard</Link>
      </p>
      <h1>Personalize your website</h1>
      <p className="muted">
        Change how the site looks for everyone: background, colours, school name, logo, the student and teacher logos and motion.
        The preview shows the result before you save. Text always stays readable: the site will not let the background make it too faint.
      </p>
      <PersonalizeForm initial={settings} schoolPhotoReady={schoolPhotoAvailable()} />

      <section className="card section pz-history" aria-labelledby="pz-history-title">
        <h2 id="pz-history-title">Recent changes</h2>
        {history.length === 0 ? (
          <p className="muted">Nothing has been changed yet.</p>
        ) : (
          <ul className="pz-history-list">
            {history.map((row) => (
              <li key={row.id} className="pz-history-row">
                {row.changedById !== null && row.changedByRole !== null ? (
                  <Avatar
                    {...avatarPropsFor(
                      { id: admin.id, role: admin.role },
                      { id: row.changedById, role: row.changedByRole, name: row.changedByName ?? "", avatarVersion: row.changedByAvatarVersion },
                      settings,
                    )}
                    size="sm"
                  />
                ) : null}
                <span>
                  <b>{row.changedByName ?? "Someone"}</b> {actionText(row)} <span className="muted">· {formatDateTime(row.changedAt)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
