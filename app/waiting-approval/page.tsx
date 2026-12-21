import Link from "next/link";
import { redirect } from "next/navigation";
import { StatusIcon } from "@/app/PublicArt";

import { homePathFor, isWaitingForApproval, requireLoggedIn } from "@/lib/auth";

import { query } from "@/lib/db";
import { env } from "@/lib/env";
import { resendVerificationEmail } from "@/lib/email-verification";

// Only our own fixed sentences are ever shown (the page never prints text from the address bar).
const MESSAGES: Record<string, string> = {
  sent: "We sent you an email. Open the link in it.",
  limit: "Too many emails were sent. Please try again in an hour.",
  off: "Email is not set up on this site yet. Please ask the school office.",
  fail: "The email could not be sent. Please try again later.",
};

async function resendAction(): Promise<void> {
  "use server";
  const user = await requireLoggedIn(); // the id comes from the session, never from the form
  if (user.role !== "teacher") redirect("/login");
  const text = await resendVerificationEmail(user.id);
  const code = text.startsWith("We sent") ? "sent" : text.startsWith("Too many") ? "limit" : text.startsWith("Email is not") ? "off" : "fail";
  redirect(`/waiting-approval?m=${code}`);
}

export const metadata = { title: "Waiting for approval" };

// Where a teacher lands until the Hakimov has approved their account (and where a rejected or deactivated teacher is sent).
// It uses requireLoggedIn (not requireUser), because every OTHER protected page sends unapproved teachers here. Anyone who is
// allowed to use the site is sent on to their own home, so approved teachers (and students) never get stuck on this page.
export default async function WaitingApprovalPage(props: { searchParams?: Promise<{ m?: string | string[] }> } = {}) {
  const user = await requireLoggedIn();
  if (!isWaitingForApproval(user)) redirect(homePathFor(user));
  // Teachers and people from outside the school wait here; the words and the "Check again" link differ a little.
  const outside = user.role === "student";
  const status = outside ? user.outsideStatus : user.teacherStatus;
  const who = outside ? "account" : "teacher account";
  const checkHref = outside ? "/dashboard" : "/admin";
  const verified = user.role !== "teacher" || (await query<{ v: boolean }>("SELECT (email_verified_at IS NOT NULL) AS v FROM users WHERE id = $1", [user.id]))[0]?.v === true;
  const m = (await (props.searchParams ?? Promise.resolve({} as { m?: string }))).m;
  const note = typeof m === "string" ? MESSAGES[m] : undefined;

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
          {verified ? (
            <p className="pub-lead">Your email address is confirmed.</p>
          ) : (
            <div className="notice-amber" role="status">
              <p>Please confirm your email address. We sent a link to {user.email}.</p>
              {note && <p>{note}</p>}
              {env.mailEnabled && (
                <form action={resendAction}>
                  <button type="submit" className="btn">Send the email again</button>
                </form>
              )}
            </div>
          )}
          <p className="muted pub-lead">Then there is nothing else to do. Log in again later, or press the button to check now.</p>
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
