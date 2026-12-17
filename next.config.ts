import type { NextConfig } from "next";
import { contentSecurityPolicy } from "./lib/csp";

const nextConfig: NextConfig = {
  // Don't advertise the framework in response headers.
  poweredByHeader: false,
  // pg and sharp (re-encodes the pictures uploaded on /admin/personalize) are Node-only packages; keep them out of the bundle.
  serverExternalPackages: ["pg", "sharp"],
  // Server actions accept 2 MB (enough for CSV uploads, keeps login/autosave bodies small).
  // The 25 MB topical pack upload uses its own admin-only Route Handler (/admin/questions/import-pack/upload).
  experimental: { serverActions: { bodySizeLimit: "2mb" } },
  // Security headers on every response.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          {
            // Strict in production; `npm run dev` also gets 'unsafe-eval' (React development needs it) and the hot-reload websocket.
            // The policy text itself lives in lib/csp.ts (a test checks both versions).
            key: "Content-Security-Policy",
            value: contentSecurityPolicy(process.env.NODE_ENV === "production"),
          },
        ],
      },
      {
        // The book reader page (/books/...) shows the PDF in an <iframe> that points at THIS route on our own site, so this one
        // route may be framed by our own pages only. It comes AFTER the catch-all rule on purpose: when two rules set the same
        // header, the LAST one wins (Next.js documents this), so every other route keeps DENY / frame-ancestors none.
        // The PDF has no sub-resources, so its policy is just the framing rule.
        source: "/api/books/:id/file",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
        ],
      },
      {
        // The logo is the same on every page. Without this Next sends max-age=0, so the browser re-asks for the
        // 62 KB file on every page view. One week is safe: the file only changes when the school sends a new logo.
        source: "/dis-logo.png",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=86400" }],
      },
      {
        // The white logo for dark mode: same caching (the pages ask for it with ?v=, see LOGO_VERSION in lib/site-settings.ts).
        source: "/dis-logo-white.png",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=86400" }],
      },
      {
        // The school photo for the "School photo" background (made by scripts/prepare-backgrounds.mjs). Big files that
        // change only when the photo is replaced and the site redeployed: one week, like the logo.
        source: "/backgrounds/:file*",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=86400" }],
      },
    ];
  },
};

export default nextConfig;
