// Same-site check for the one POST route handler (the topical-pack upload).
// Next.js compares the Origin header with the Host for SERVER ACTIONS, but not for route handlers, so we do it ourselves.
// Pure text in, true/false out (no imports), so a test can check every case.
//
// Rules:
//  - the Origin must be a plain "scheme://host[:port]" (so "null", paths, junk and non-http schemes are refused);
//  - its host name must equal the Host name, and the ports must match (a missing port means the scheme's default: 80 / 443);
//  - the scheme itself is not compared with the Host (behind Railway's proxy we only ever see the Host, not the outer scheme).
// The caller decides what to do when there is NO Origin header at all (see the upload route: it lets that through).
export function isSameOrigin(origin: string, host: string | null | undefined): boolean {
  if (!host) return false;

  let originUrl: URL;
  let hostUrl: URL;
  try {
    originUrl = new URL(origin);
    hostUrl = new URL(`http://${host}`); // only used to split the Host header into name and port
  } catch {
    return false; // malformed
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") return false;
  if (originUrl.origin !== origin) return false; // has a path, user name, or is not written the way browsers write it
  if (hostUrl.username || hostUrl.password || hostUrl.pathname !== "/" || hostUrl.search || hostUrl.hash) return false;

  const defaultPort = originUrl.protocol === "https:" ? "443" : "80";
  const originPort = originUrl.port || defaultPort;
  // hostUrl is "http:", so it hides port 80 itself; read the explicit port from the text instead.
  const hostPort = /:(\d+)$/.exec(host)?.[1] ?? defaultPort;
  return originUrl.hostname === hostUrl.hostname && originPort === hostPort;
}
