import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { getCurrentUser, isWaitingForApproval } from "@/lib/auth";
import { logoutAction } from "@/app/actions/auth";
import { PageFx } from "@/components/wow/PageFx";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Avatar } from "@/components/Avatar";
import { avatarPropsFor } from "@/lib/avatars-view";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { teachersMarkEverything } from "@/lib/teacher-checking";
import { htmlAttributes, settingsCss } from "@/lib/site-settings";
import { SchoolMark } from "@/components/SchoolMark";
import { PresenceBeat } from "@/components/PresenceBeat";
import "./globals.css";

// Runs in <head>, BEFORE the page paints, so a visitor who chose dark never sees a flash of light colours.
// The visitor's own choice (localStorage "dis-theme", see components/ThemeToggle.tsx) always wins. Without one, the site's
// default theme is used: the server writes it on <html data-default-theme="light|dark"> (from /admin/personalize).
// localStorage may be blocked, so reading it is wrapped in try/catch. A FIXED string: nothing is ever put into it.
// The school's own website, linked from the menu and the footer.
const SCHOOL_WEBSITE = "https://school.dombit.uz/";
const THEME_SCRIPT = `try{var d=document.documentElement,t=null;try{t=localStorage.getItem("dis-theme")}catch(e){}if(t==="dark"||t!=="light"&&d.getAttribute("data-default-theme")==="dark")d.setAttribute("data-theme","dark")}catch(e){}`;

// Page titles read "<page> · <school name>" (a page without its own title just shows the school name). The name comes from
// /admin/personalize (default "Dombit International School"); the settings are kept in memory, so this costs no query.
// The favicon is app/icon.png, a resized copy of design/dis-logo.png (Next.js picks it up by its name).
export async function generateMetadata(): Promise<Metadata> {
  const school = (await getEffectiveSiteSettings()).schoolName;
  return {
    title: { default: school, template: `%s · ${school}` },
    description: `${school}: practise AS and A Level questions and get your answers marked.`,
  };
}

// themeColor tints the browser bar on phones. It must be a literal colour: it is the logo's main violet
// (the same value as --violet-600 in app/globals.css; tests/design.test.ts checks they match).
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#1d4ed8" };

// The page frame: logo + school name + navigation that depends on who is logged in, and the footer.
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Asked together: the look chosen on /admin/personalize is kept in memory, but about once a minute it is re-read from
  // the database, and then the page must not wait for that AFTER the session lookup.
  const [user, site] = await Promise.all([getCurrentUser(), getEffectiveSiteSettings()]);
  // A user who must choose a new password sees no site links yet, only "Change password" and "Log out".
  // A teacher who is waiting for approval (or rejected / deactivated) sees only "Log out". (The menu is just a courtesy:
  // every page and action checks this again on the server.)
  const blocked = user !== null && isWaitingForApproval(user);
  const full = user && !user.mustChangePassword && !blocked ? user : null;
  const checking = teachersMarkEverything(); // teachers check every test: "Tests to check" replaces the AI review list

  return (
    // suppressHydrationWarning: the script below changes <html data-theme> before React starts (on purpose).
    // The data-* attributes (background kind, motion, corners, shadows) and the <style> below (CSS variables only) apply it.
    <html lang="en" data-default-theme={site.defaultTheme} {...htmlAttributes(site)} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        {/* Only custom properties, built from checked settings (never from typed text: the school name is not in it). */}
        <style id="site-settings">{settingsCss(site)}</style>
      </head>
      {/* suppressHydrationWarning: browser extensions (e.g. Grammarly: data-gr-ext-installed) add attributes to <body>
          before React starts. This only ignores ATTRIBUTE differences on <body> itself, not on anything inside it. */}
      {/* with-menu: on a laptop the header is the menu panel on the left. A visitor who is not logged in has almost no links,
          so they get no panel: the logo and links stand straight on the page (guest). */}
      <body className={user ? "with-menu" : "guest"} suppressHydrationWarning>
        {/* The snow layer (.snow in globals.css) is switched off: to bring it back, render <div className="snow" aria-hidden="true" /> here. */}
        {/* Keyboard users can jump past the menu straight to the page content (shown only while it has focus). */}
        <a href="#main" className="ui-skip-link">
          Skip to content
        </a>
        <header className="site-header">
          <div className="container header-inner">
            <Link href="/" className="brand">
              {/* The official logo file, unchanged (public/dis-logo.png is a copy of design/dis-logo.png), or the PNG the */}
              {/* Main Admin uploaded on /admin/personalize (served by /api/site-images). */}
              <SchoolMark site={site} width={60} height={40} className="brand-logo" />
              <span className="brand-name">{site.schoolName}</span>
            </Link>
            <nav className="nav" aria-label="Main">
              {full?.role === "student" && <Link href="/dashboard">My tests</Link>}
              {full?.role === "student" && <Link href="/history">History</Link>}
              {full?.role === "student" && <Link href="/help">Help</Link>}
              {full?.role === "admin" && <Link href="/admin">Admin</Link>}
              {full?.role === "admin" && checking && <Link href="/admin/check">Tests to check</Link>}
              {full?.role === "admin" && <Link href="/admin/teachers">Teachers</Link>}
              {full?.role === "admin" && <Link href="/admin/outside">Outside people</Link>}
              {full?.role === "teacher" && <Link href="/admin">Dashboard</Link>}
              {full?.role === "teacher" && checking && <Link href="/admin/check">Tests to check</Link>}
              {full && <Link href="/books">Books</Link>}
              {/* The school's own AI helper (another site): opens in a new tab */}
              {full && <a href="https://dombit.manus.space/" target="_blank" rel="noopener noreferrer">School AI</a>}
              {(full?.role === "admin" || full?.role === "teacher") && <Link href="/admin/students">Students</Link>}
              {(full?.role === "admin" || full?.role === "teacher") && <Link href="/admin/live">Live</Link>}
              {full?.role === "admin" && <Link href="/admin/subjects">Subjects</Link>}
              {(full?.role === "admin" || full?.role === "teacher") && <Link href="/admin/questions">Questions</Link>}
              {(full?.role === "admin" || full?.role === "teacher") && <Link href="/admin/classes">Classes</Link>}
              {full?.role === "teacher" && !checking && <Link href="/admin/review">Review</Link>}
              {(full?.role === "student" || full?.role === "teacher" || full?.role === "admin") && <Link href="/profile">My profile</Link>}
              {user && !blocked && <Link href="/change-password">Change password</Link>}
              {/* The school's own website (opens in a new tab; a plain link). */}
              <a href={SCHOOL_WEBSITE} target="_blank" rel="noopener noreferrer">
                School website
              </a>
              {user ? (
                <form action={logoutAction}>
                  <span className="person">
                    <Avatar {...avatarPropsFor(user, user, site)} size="sm" />
                    <span className="muted nav-name">
                      {user.name}
                      {user.className ? ` · ${user.className}` : ""}
                    </span>
                  </span>
                  <button type="submit" className="btn btn-small btn-ghost">
                    Log out
                  </button>
                </form>
              ) : (
                <>
                  <Link href="/login">Log in</Link>
                  <Link href="/register">Register</Link>
                </>
              )}
            </nav>
            {/* The light / dark switch: in the header of every page (login and register included). */}
            <ThemeToggle />
          </div>
        </header>
        {/* Students report that they are on the site (see components/PresenceBeat.tsx); nobody else is tracked. */}
        {(full?.role === "student" || full?.role === "teacher") && <PresenceBeat />}
        {/* Sparks from the clicked link and the circle that opens the next page (decoration, off with reduced motion). */}
        <PageFx />
        <main id="main" className="container">{children}</main>
        <footer className="container site-footer">
          <strong>{site.schoolName}</strong>
          <Link href="/privacy">Privacy</Link>
          <a href={SCHOOL_WEBSITE} target="_blank" rel="noopener noreferrer">School website</a>
          <span className="ui-footer-note">Past-paper questions and mark schemes are © Cambridge University Press &amp; Assessment, used here for classroom practice.</span>
        </footer>
      </body>
    </html>
  );
}
