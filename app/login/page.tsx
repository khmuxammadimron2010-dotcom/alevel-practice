import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser, homePathFor } from "@/lib/auth";
import { env } from "@/lib/env";
import { googleMessageFor } from "@/lib/google/oauth";
import { PublicHero } from "@/app/PublicArt";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { siteLogoUrl } from "@/lib/site-settings";
import { LoginForm } from "./LoginForm";

export const metadata = { title: "Log in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ google?: string }> }) {
  const user = await getCurrentUser();
  if (user) redirect(homePathFor(user)); // already logged in

  // A failed Google sign-in comes back as ?google=<code>; only OUR own sentence for that code is ever shown.
  const notice = googleMessageFor((await searchParams).google);
  // School name, logo and welcome line from /admin/personalize (kept in memory; the original logo is /dis-logo.png).
  const site = await getEffectiveSiteSettings();
  const logoUrl = siteLogoUrl(site);

  return (
    // Two sides on a laptop (a violet welcome panel and the form), stacked on a phone. Layout only.
    <div className="pub-split">
      <PublicHero eyebrow="AS &amp; A Level practice" title="Welcome back. Pick up where you left off." text="Practise past-paper style questions, finish the test, and get your marks and feedback." />
      <div className="pub-panel">
        {/* The official logo, larger on the log-in page (the file is unchanged). */}
        <div className="auth-logo">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={logoUrl} alt="" width={98} height={110} />
          <p className="auth-school">{site.schoolName}</p>
        </div>
        <h1>Log in</h1>
        {/* The welcome line typed by the Main Admin: plain text (React escapes it), hidden when empty. */}
        {site.welcomeLine ? <p className="auth-welcome muted">{site.welcomeLine}</p> : null}
        <LoginForm googleEnabled={env.googleEnabled} notice={notice} />
        <p className="muted pub-switch">
          New here? <Link href="/register">Create an account</Link> (students need the class access code; teachers are approved by the Hakimov).
        </p>
      </div>
    </div>
  );
}
