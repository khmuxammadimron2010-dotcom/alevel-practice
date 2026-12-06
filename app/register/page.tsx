import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser, homePathFor } from "@/lib/auth";
import { listClasses } from "@/lib/classes";
import { env } from "@/lib/env";
import { googleMessageFor } from "@/lib/google/oauth";
import { PublicHero } from "@/app/PublicArt";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { siteLogoUrl } from "@/lib/site-settings";
import { RegisterForm } from "./RegisterForm";

export const metadata = { title: "Create your account" };

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ google?: string }> }) {
  const user = await getCurrentUser();
  if (user) redirect(homePathFor(user));

  const classes = await listClasses();
  // A failed Google sign-in comes back as ?google=<code>; only OUR own sentence for that code is ever shown.
  const notice = googleMessageFor((await searchParams).google);
  // School name, logo from /admin/personalize (kept in memory; the original logo is /dis-logo.png).
  const site = await getEffectiveSiteSettings();
  const logoUrl = siteLogoUrl(site);

  return (
    // Two sides on a laptop (a violet welcome panel and the form), stacked on a phone. Layout only.
    <div className="pub-split">
      <PublicHero eyebrow="Join your class" title="Practise smarter, one question at a time." text="Make your account in a minute. Students need the class access code from their teacher." />
      <div className="pub-panel">
        {/* The official logo, larger on the register page (the file is unchanged). */}
        <div className="auth-logo">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={logoUrl} alt="" width={98} height={110} />
          <p className="auth-school">{site.schoolName}</p>
        </div>
        <h1>Create your account</h1>
        {/* Students need a class to tick; teachers do not, so the form is always shown (the student side explains when there are no classes). */}
        <RegisterForm classes={classes} googleEnabled={env.googleEnabled} notice={notice} />
        <p className="muted pub-switch">
          Already registered? <Link href="/login">Log in</Link>
        </p>
      </div>
    </div>
  );
}
