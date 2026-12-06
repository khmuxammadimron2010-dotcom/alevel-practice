// The Content-Security-Policy sent with every page (see next.config.ts). Pure text, no imports, so a test can check it.
//
// PRODUCTION is strict: scripts only from our own site (plus the inline scripts Next.js and our theme switch need), no eval,
// no plugins, no framing, forms only to ourselves, and connections only to ourselves.
//
// DEVELOPMENT (`npm run dev`) is the same plus two things that only the development tools need:
//  - 'unsafe-eval' in script-src: React's development build rebuilds call stacks with eval(). Without it the browser blocks it
//    and the Next.js error overlay shows "eval() is not supported in this environment". NEVER in production.
//  - ws: / wss: in connect-src: the hot-reload websocket (Safari does not count a websocket to the same host as 'self').
//
// Google sign-in needs nothing here: our server answers the button with a redirect, and the browser then simply navigates
// to accounts.google.com (a navigation, not a script, image or form request), and back to our own /auth/google/callback.
export function contentSecurityPolicy(isProduction: boolean): string {
  const scriptSrc = ["'self'", "'unsafe-inline'"];
  const connectSrc = ["'self'"];
  if (!isProduction) {
    scriptSrc.push("'unsafe-eval'");
    connectSrc.push("ws:", "wss:");
  }
  return [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self'",
    `connect-src ${connectSrc.join(" ")}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Only the Google Drive preview (book reader) and our own pages (the PDF route) may be shown in a frame; nothing else.
    "frame-src 'self' https://drive.google.com",
    "frame-ancestors 'none'",
  ].join("; ");
}
