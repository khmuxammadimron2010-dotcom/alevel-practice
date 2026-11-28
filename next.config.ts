import type { NextConfig } from "next";
import { contentSecurityPolicy } from "./lib/csp";

const nextConfig: NextConfig = {
  // Don't advertise the framework in response headers.
  poweredByHeader: false,
  // pg is a Node-only package; keep it out of the bundle.
  serverExternalPackages: ["pg"],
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
    ];
  },
};

export default nextConfig;
