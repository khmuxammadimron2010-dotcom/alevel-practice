import Link from "next/link";
import { redirect } from "next/navigation";
import { StatusIcon } from "@/app/PublicArt";
import { homePathFor, isBlockedTeacher, requireLoggedIn } from "@/lib/auth";

export const metadata = { title: "Waiting for approval" };

// Where a teacher lands until the Main Admin has approved their account (and where a rejected or deactivated teacher is sent).
// It uses requireLoggedIn (not requireUser), because every OTHER protected page sends unapproved teachers here. Anyone who is
// allowed to use the site is sent on to their own home, so approved teachers (and students) never get stuck on this page.
export default async function WaitingApprovalPage() {
  const user = await requireLoggedIn();
  if (!isBlockedTeacher(user)) redirect(homePathFor(user));

  return (
    <div className="card narrow pub-solo">
      {user.teacherStatus === "pending" || user.teacherStatus === null ? (
        <>
          <StatusIcon kind="hourglass" />
          <h1>Waiting for approval</h1>
          <p className="pub-lead">Thank you, {user.name}. Your teacher account has been created, but the Main Admin has to approve it before you can use the site.</p>
          {/* Where things stand (decoration only; the real status is read on the server). */}
          <ol className="pub-steps" aria-label="Progress">
            <li className="pub-step-done">Account created</li>
            <li className="pub-step-now">The Main Admin looks at your request</li>
            <li>You can start using the site</li>
          </ol>
          <p className="muted pub-lead">There is nothing else to do. Log in again later, or press the button to check now.</p>
          {/* /admin sends an approved teacher to their dashboard, and an unapproved one back here. */}
          <p className="pub-actions"><Link href="/admin" className="btn">Check again</Link></p>
        </>
      ) : user.teacherStatus === "rejected" ? (
        <>
          <StatusIcon kind="stop" />
          <h1>Account not approved</h1>
          <p className="pub-lead">The Main Admin did not approve this teacher account. If you think this is a mistake, please ask them directly.</p>
        </>
      ) : (
        <>
          <StatusIcon kind="pause" />
          <h1>Account switched off</h1>
          <p className="pub-lead">The Main Admin has deactivated this teacher account, so you cannot use the site right now. Please ask them if you need it back.</p>
          <p className="pub-actions"><Link href="/admin" className="btn">Check again</Link></p>
        </>
      )}
    </div>
  );
}
