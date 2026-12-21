import Link from "next/link";
import { redirect } from "next/navigation";
import { homePathFor, isWaitingForApproval, requireLoggedIn } from "@/lib/auth";
import { StatusIcon } from "@/app/PublicArt";
import { ChangePasswordForm } from "./ChangePasswordForm";

// Any logged-in user (student or teacher) can change their own password here. A student whose
// password was reset by the teacher is sent here and cannot use the rest of the site until they do.
export default async function ChangePasswordPage() {
  // requireLoggedIn (not requireUser): this is the one page that a user who MUST change their password can open.
  const user = await requireLoggedIn();
  // A teacher who is waiting for approval (or rejected / deactivated) can use nothing but the waiting page.
  if (isWaitingForApproval(user)) redirect("/waiting-approval");
  const forced = user.mustChangePassword;

  return (
    <div className="card narrow pub-solo">
      <StatusIcon kind="lock" />
      <h1>{forced ? "Choose a new password" : "Change password"}</h1>
      {forced ? (
        <p className="pub-lead">
          Your teacher gave you a temporary password. Choose your own password now. You can use the site as soon as
          you have done it.
        </p>
      ) : (
        <p className="muted pub-lead">When you change your password you are logged out on every other device.</p>
      )}
      <ChangePasswordForm forced={forced} />
      {!forced && <p className="pub-back"><Link href={homePathFor(user)}>← Back</Link></p>}
    </div>
  );
}
