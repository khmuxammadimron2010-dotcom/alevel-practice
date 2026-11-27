import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { logoutAction } from "@/app/actions/auth";
import "./globals.css";

export const metadata: Metadata = {
  title: "A Level Practice",
  description: "Practise AS and A Level questions and get your answers marked.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

// The page frame: top bar with navigation that depends on who is logged in.
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();

  return (
    <html lang="en">
      <body>
        <header className="site-header">
          <div className="container header-inner">
            <Link href="/" className="brand">
              A Level Practice
            </Link>
            <nav className="nav">
              {user?.role === "student" && <Link href="/dashboard">My tests</Link>}
              {user?.role === "admin" && <Link href="/admin">Admin</Link>}
              {user?.role === "admin" && <Link href="/admin/classes">Classes</Link>}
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
          </div>
        </header>
        <main className="container">{children}</main>
      </body>
    </html>
  );
}
