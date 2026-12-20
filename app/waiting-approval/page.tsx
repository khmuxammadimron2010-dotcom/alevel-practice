import Link from "next/link";
import { redirect } from "next/navigation";
import { StatusIcon } from "@/app/PublicArt";
import { homePathFor, isWaitingForApproval, requireLoggedIn } from "@/lib/auth";

export const metadata = { title: "Waiting for approval" };

// Where a teacher lands until the Hakimov has approved their account (and where a rejected or deactivated teacher is sent).
// It uses requireLoggedIn (not requireUser), because every OTHER protected page sends unapproved teachers here. Anyone who is
// allowed to use the site is sent on to their own home, so approved teachers (and students) never get stuck on this page.
export default async function WaitingApprovalPage() {
  const user = await requireLoggedIn();
  if (!isWaitingForApproval(user)) redirect(homePathFor(user));
  // Teachers and people from outside the school wait here; the words and the "Check again" link differ a little.
  const outside = user.role === "student";
  const status = outside ? user.outsideStatus : user.teacherStatus;
  const who = outside ? "account" : "teacher account";
  const checkHref = outside ? "/dashboard" : "/admin";

  return (
    <div className="card narrow pub-solo">
      {status === "pending" || status === null ? (
        <>
          <StatusIcon kind="hourglass" />
          <h1>Waiting for approval</h1>
          <p className="pub-lead">Thank you, {user.name}. Your {who} has been created. Please wait until the owner or admin approves you; then you can use the site.</p>
          {/* Where things stand (decoration only; the real status is read on the server). */}
          <ol className="pub-steps" aria-label="Progress">
            <li className="pub-step-done">Account created</li>
            <li className="pub-step-now">The owner or admin looks at your request</li>
            <li>You can start using the site</li>
          </ol>
          <p className="muted pub-lead">There is nothing else to do. Log in again later, or press the button to check now.</p>
          {/* /admin sends an approved teacher to their dashboard, and an unapproved one back here. */}
          <p className="pub-actions"><Link href={checkHref} className="btn">Check again</Link></p>
        </>
      ) : status === "rejected" ? (
        <>
          <StatusIcon kind="stop" />
          <h1>Account not approved</h1>
          <p className="pub-lead">The school did not approve this {who}. If you think this is a mistake, please ask them directly.</p>
        </>
      ) : (
        <>
          <StatusIcon kind="pause" />
          <h1>Account switched off</h1>
          <p className="pub-lead">The school has deactivated this {who}, so you cannot use the site right now. Please ask them if you need it back.</p>
          <p className="pub-actions"><Link href={checkHref} className="btn">Check again</Link></p>
        </>
      )}
    </div>
  );
}
