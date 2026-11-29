import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { getCurrentUser, isBlockedTeacher } from "@/lib/auth";
import { logoutAction } from "@/app/actions/auth";
import { ThemeToggle } from "@/components/ThemeToggle";
import { SnowField } from "@/components/SnowField";
import "./globals.css";

const SCHOOL = "Dombit International School";
// Falling-snow season (styling only). Set to "" after the holidays to switch the snow off everywhere.
const SEASON = "newyear";

// Runs in <head>, BEFORE the page paints, so a visitor who chose dark never sees a flash of light colours.
// First-time visitors get LIGHT (nothing is set). localStorage may be blocked, so it is wrapped in try/catch.
// The key and values match components/ThemeToggle.tsx.
const THEME_SCRIPT = `try{if(localStorage.getItem("dis-theme")==="dark")document.documentElement.setAttribute("data-theme","dark")}catch(e){}`;

// Page titles read "<page> · Dombit International School" (a page without its own title just shows the school name).
// The favicon is app/icon.png, a resized copy of design/dis-logo.png (Next.js picks it up by its name).
export const metadata: Metadata = {
  title: { default: SCHOOL, template: `%s · ${SCHOOL}` },
  description: `${SCHOOL}: practise AS and A Level questions and get your answers marked.`,
};

// themeColor tints the browser bar on phones. It must be a literal colour: it is the logo's main violet
// (the same value as --violet-600 in app/globals.css; tests/design.test.ts checks they match).
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#623697" };

// The page frame: logo + school name + navigation that depends on who is logged in, and the footer.
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  // A user who must choose a new password sees no site links yet, only "Change password" and "Log out".
  // A teacher who is waiting for approval (or rejected / deactivated) sees only "Log out". (The menu is just a courtesy:
  // every page and action checks this again on the server.)
  const blocked = user !== null && isBlockedTeacher(user);
  const full = user && !user.mustChangePassword && !blocked ? user : null;

  return (
    // suppressHydrationWarning: the script below changes <html data-theme> before React starts (on purpose).
    <html lang="en" data-season={SEASON || undefined} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        {/* Mouse-reactive canvas snow, only while SEASON is set. */}
        {SEASON ? <SnowField /> : null}
        {/* Keyboard users can jump past the menu straight to the page content (shown only while it has focus). */}
        <a href="#main" className="ui-skip-link">
          Skip to content
        </a>
        <header className="site-header">
          <div className="container header-inner">
            <Link href="/" className="brand">
              {/* The official logo file, unchanged (public/dis-logo.png is a copy of design/dis-logo.png). */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/dis-logo.png" alt="" width={36} height={40} className="brand-logo" />
              <span className="brand-name">{SCHOOL}</span>
            </Link>
            <nav className="nav" aria-label="Main">
              {full?.role === "student" && <Link href="/dashboard">My tests</Link>}
              {full?.role === "student" && <Link href="/history">History</Link>}
              {full?.role === "student" && <Link href="/help">Help</Link>}
              {full?.role === "admin" && <Link href="/admin">Admin</Link>}
              {full?.role === "admin" && <Link href="/admin/teachers">Teachers</Link>}
              {full?.role === "teacher" && <Link href="/admin">Dashboard</Link>}
              {(full?.role === "admin" || full?.role === "teacher") && <Link href="/admin/students">Students</Link>}
              {full?.role === "admin" && <Link href="/admin/subjects">Subjects</Link>}
              {(full?.role === "admin" || full?.role === "teacher") && <Link href="/admin/questions">Questions</Link>}
              {(full?.role === "admin" || full?.role === "teacher") && <Link href="/admin/classes">Classes</Link>}
              {full?.role === "teacher" && <Link href="/admin/review">Review</Link>}
              {user && !blocked && <Link href="/change-password">Change password</Link>}
              {user ? (
                <form action={logoutAction}>
                  <span className="muted nav-name">
                    {user.name}
                    {user.className ? ` · ${user.className}` : ""}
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
        <main id="main" className="container">{children}</main>
        <footer className="container site-footer">
          <strong>{SCHOOL}</strong>
          <span className="ui-footer-note">Past-paper questions and mark schemes are © Cambridge University Press &amp; Assessment, used here for classroom practice.</span>
        </footer>
      </body>
    </html>
  );
}
