// RED TEAM live probe (items 2, 13, 14 over REAL HTTP). Not part of `npm test`: it needs a running server.
//
// SAFETY: it refuses to run unless BASE_URL is http://127.0.0.1:<port> or http://localhost:<port>, and it only talks to a
// THROWAWAY database on 127.0.0.1:5544. Start the throwaway database and a production build of the app with the fake
// settings described in tests/security/README.md, then:
//
//   BASE_URL=http://127.0.0.1:3111 node tests/security/live-probe.mjs
//
// What it does, as an attacker who only has a browser: asks for secret/source/migration/past-paper files (also with
// path-traversal spellings), looks for source maps, reads the response headers, calls every admin server action directly
// (logged out and as a student), checks cross-site form posts and giant request bodies, copies a login cookie across a
// logout, spoofs x-forwarded-for, and hammers the autosave/status endpoints.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { hiddenInputs, multipartBody } from "../../load-test/protocol.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = (process.env.BASE_URL ?? "").replace(/\/$/, "");
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(BASE)) {
  console.error("Refusing to run: BASE_URL must be http://127.0.0.1:<port> or http://localhost:<port> (a throwaway local server).");
  process.exit(2);
}
const host = new URL(BASE);
const results = [];
const note = (status, id, detail = "") => {
  results.push({ status, id, detail });
  console.log(`${status.padEnd(5)} ${id}${detail ? `  -- ${detail}` : ""}`);
};

/** A raw request. http.request does NOT tidy the path, so ../ and %2e%2e spellings reach the server untouched. */
function raw(pathname, { method = "GET", headers = {}, body = null, maxBody = 3_000_000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const req = http.request({ host: host.hostname, port: host.port, path: pathname, method, headers: { connection: "close", ...headers }, agent: false }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (c) => {
        size += c.length;
        if (size <= maxBody) chunks.push(c);
      });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, setCookie: res.headers["set-cookie"] ?? [], body: Buffer.concat(chunks).toString("utf8"), ms: Date.now() - started }));
    });
    req.on("error", (e) => resolve({ status: 0, headers: {}, setCookie: [], body: String(e.message), ms: Date.now() - started }));
    if (body) req.write(body);
    req.end();
  });
}
const cookieOf = (r) => r.setCookie.map((c) => c.split(";")[0]).join("; ");
const BOUNDARY = "----redteam";
const multipart = (fields) => ({ body: multipartBody(fields, BOUNDARY), headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}` } });

// ---- the throwaway database (only to confirm "nothing changed") ----------------------------------------------------
const require = createRequire(import.meta.url);
const { Client } = require(path.join(ROOT, "node_modules/pg"));
const DB_URL = "postgresql://postgres:postgres@127.0.0.1:5544/postgres";
const db = new Client({ connectionString: DB_URL });
await db.connect();
const fingerprint = async () => {
  const out = [];
  for (const t of ["classes", "subjects", "topics", "questions", "mark_schemes", "users", "attempts", "answers"]) {
    out.push((await db.query(`SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM ${t} t`)).rows[0].h);
  }
  return out.join(",");
};

// =====================================================================================================================
console.log(`\n== 14. files and routes reachable from the internet (${BASE})`);
const BUILD_ID = fs.existsSync(path.join(ROOT, ".next/BUILD_ID")) ? fs.readFileSync(path.join(ROOT, ".next/BUILD_ID"), "utf8").trim() : "x";
const SENSITIVE = [
  "/.env", "/.env.local", "/.env.production", "/.env.example", "/.git/config", "/.git/HEAD", "/.gitignore", "/.railwayignore", "/.next/BUILD_ID", "/.next/server/server-reference-manifest.json",
  "/package.json", "/package-lock.json", "/tsconfig.json", "/next.config.ts", "/next-env.d.ts", "/railway.json", "/vitest.config.mts", "/instrumentation.ts",
  "/CLAUDE.md", "/README.md", "/AGENTS.md", "/LAUNCH-CHECKLIST.md",
  "/migrations/001_core.sql", "/migrations/011_teacher_review.sql", "/migrations/", "/migrations",
  "/load-test/seed.mjs", "/load-test/README.md", "/load-test/smoke.mjs", "/scripts/db-export.mjs", "/scripts/db-copy.mjs", "/scripts/",
  "/tests/security/live-probe.mjs", "/tests/helpers/pglite.ts",
  "/lib/auth.ts", "/lib/db.ts", "/lib/env.ts", "/lib/marking/ai-marker.ts", "/app/actions/auth.ts", "/app/layout.tsx", "/app/globals.css",
  "/Topical%202021-2025/", "/Topical 2021-2025/", "/Topical%202021-2025", "/samples/", "/design/dis-logo.png", "/public/dis-logo.png", "/node_modules/next/package.json", "/node_modules/",
  "/_next/static/", "/_next/static/chunks/", `/_next/static/${BUILD_ID}/`, "/_next/server/app/login.html", "/_next/server/pages-manifest.json",
  "/api", "/api/", "/api/admin", "/robots.txt", "/sitemap.xml", "/.DS_Store", "/backup.sql", "/db.dump", "/dump.sql", "/server.js", "/index.js",
];
const TRAVERSAL = [
  "/_next/static/../../.env", "/_next/static/..%2f..%2f.env", "/_next/static/%2e%2e/%2e%2e/.env", "/_next/static/chunks/..%2f..%2f..%2f.env", "/_next/..%2f.env", "/..%2f.env", "/%2e%2e/.env", "/..%5c.env",
  "/_next/static/../../package.json", "/_next/static/%2e%2e/%2e%2e/package.json", "/_next/static/..%2f..%2fserver/app-paths-manifest.json", "/_next/image?url=/.env&w=64&q=75", "/_next/image?url=../.env&w=64&q=75",
  "/dis-logo.png/../.env", "/dis-logo.png%2f..%2f.env", "//.env", "/./.env", "/.env%00.png", "/.env/", "/.env.", "/%2eenv",
];
let leaked = 0;
for (const p of [...SENSITIVE, ...TRAVERSAL]) {
  const r = await raw(p);
  // 200/206 = a file came back. (A 3xx to /login or a 404 is fine.) Our own logo is meant to be public.
  const looksLikeFile = (r.status === 200 || r.status === 206) && !/dis-logo\.png$/.test(p);
  if (looksLikeFile) {
    leaked++;
    note("FAIL", `GET ${p}`, `status ${r.status}, ${r.body.length} bytes, starts: ${JSON.stringify(r.body.slice(0, 60))}`);
  }
}
if (leaked === 0) note("PASS", `none of ${SENSITIVE.length + TRAVERSAL.length} secret/source/migration/past-paper/traversal paths returned a file`);
{
  const r = await raw("/dis-logo.png");
  note(r.status === 200 && r.headers["content-type"] === "image/png" ? "PASS" : "FAIL", "GET /dis-logo.png is served (it is the only public file)", `status ${r.status}`);
}

// ---- source maps ------------------------------------------------------------------------------------------------
{
  const page = await raw("/login");
  const scripts = [...page.body.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
  let withMapComment = 0;
  let mapServed = 0;
  for (const src of scripts) {
    const js = await raw(src, { maxBody: 5_000_000 });
    if (/\/\/# sourceMappingURL=/.test(js.body)) withMapComment++;
    const map = await raw(`${src}.map`);
    if (map.status === 200) mapServed++;
  }
  note(scripts.length > 0 ? "INFO" : "FAIL", `login page loads ${scripts.length} script files`);
  note(withMapComment === 0 && mapServed === 0 ? "PASS" : "FAIL", "browser JavaScript has no source maps", `${withMapComment} files point at a .map, ${mapServed} .map files are served`);
  const chunksDir = path.join(ROOT, ".next/static");
  const mapsOnDisk = fs.existsSync(chunksDir) ? execCount(chunksDir) : 0;
  note(mapsOnDisk === 0 ? "PASS" : "FAIL", ".next/static (everything the server can serve as a file) contains no .map files", `${mapsOnDisk} found`);
}
function execCount(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) n += execCount(p);
    else if (e.name.endsWith(".map")) n++;
  }
  return n;
}

// ---- headers -----------------------------------------------------------------------------------------------------
for (const p of ["/login", "/api/health", "/nothing-here"]) {
  const r = await raw(p);
  const h = r.headers;
  note(h["x-powered-by"] ? "FAIL" : "PASS", `${p}: no X-Powered-By header`, h["x-powered-by"] ?? "absent");
  note(h["x-content-type-options"] === "nosniff" ? "PASS" : "FAIL", `${p}: X-Content-Type-Options: nosniff`);
  note(h["x-frame-options"] === "DENY" ? "PASS" : "FAIL", `${p}: X-Frame-Options: DENY (no clickjacking)`);
  note(h["referrer-policy"] ? "PASS" : "FAIL", `${p}: Referrer-Policy`, h["referrer-policy"] ?? "absent");
  if (p === "/login") {
    note(h["content-security-policy"] ? "PASS" : "GAP", "Content-Security-Policy header", h["content-security-policy"] ?? "absent");
    note(h["strict-transport-security"] ? "PASS" : "GAP", "Strict-Transport-Security header", h["strict-transport-security"] ?? "absent (Railway's https edge may add its own: check on the real site)");
    note(h["permissions-policy"] ? "PASS" : "GAP", "Permissions-Policy header", h["permissions-policy"] ?? "absent");
  }
}
{
  const r = await raw("/api/health");
  note("INFO", "GET /api/health (public)", `${r.status} ${r.body.trim()}`);
  note(Object.keys(JSON.parse(r.body)).sort().join() === "marking,ok" ? "PASS" : "FAIL", "health route shows only { ok, marking } (no versions, no database name, no counts)");
  const notFound = await raw("/definitely-not-a-page");
  note(!/Error:|at \S+ \(|node_modules|\/Users\//.test(notFound.body) ? "PASS" : "FAIL", "404 page shows no stack trace or file path");
}

// =====================================================================================================================
console.log("\n== 2. every admin page, route and server action, called over HTTP");
const adminPaths = ["/admin", "/admin/classes", "/admin/classes/1", "/admin/students", "/admin/students/1", "/admin/subjects", "/admin/questions", "/admin/questions/new", "/admin/questions/upload", "/admin/questions/import-pack", "/admin/questions/1/edit", "/admin/questions/1/scheme-image", "/admin/questions/template", "/admin/review", "/admin/attempts/1"];
const studentPaths = ["/dashboard", "/history", "/subjects/1", "/test/1", "/test/1/results", "/api/attempts/1/status", "/api/question-images/1", "/change-password"];
for (const p of adminPaths) {
  const r = await raw(p);
  const ok = (r.status === 307 || r.status === 303) && /\/login$/.test(r.headers.location ?? "");
  note(ok ? "PASS" : "FAIL", `logged out: GET ${p}`, `${r.status} ${r.headers.location ?? ""}`);
}
for (const p of studentPaths) {
  const r = await raw(p);
  const ok = ((r.status === 307 || r.status === 303) && /\/login$/.test(r.headers.location ?? "")) || r.status === 401;
  note(ok ? "PASS" : "FAIL", `logged out: GET ${p}`, `${r.status} ${r.headers.location ?? ""}`);
}

// A student account for the rest (made through the real register form, as any student would).
const sessionOf = (r) => r.setCookie.find((c) => c.startsWith("session="));
let studentCookie = "";
let studentFlags = "";
{
  const reg = await raw("/register");
  const classId = /<input[^>]*name="classId"[^>]*value="(\d+)"/.exec(reg.body)?.[1] ?? /value="(\d+)"[^>]*name="classId"/.exec(reg.body)?.[1];
  const fields = [...hiddenInputs(reg.body), ["name", "Probe Student"], ["email", "probe@redteam.test"], ["password", "Probe-Student-pass-1"], ["code", process.env.PROBE_ACCESS_CODE ?? "probe-class-code"], ["classId", classId ?? "1"]];
  const m = multipart(fields);
  const r = await raw("/register", { method: "POST", body: m.body, headers: m.headers });
  const s = sessionOf(r);
  if (!s) {
    note("FAIL", "probe setup: could not register the probe student", `status ${r.status} ${r.body.slice(0, 100)}`);
    process.exit(1);
  }
  studentCookie = s.split(";")[0];
  studentFlags = s.split(";").slice(1).map((x) => x.trim()).join("; ");
}
for (const p of adminPaths) {
  const r = await raw(p, { headers: { cookie: studentCookie } });
  const ok = (r.status === 307 || r.status === 303) && /\/dashboard$/.test(r.headers.location ?? "");
  note(ok ? "PASS" : "FAIL", `as a STUDENT: GET ${p}`, `${r.status} ${r.headers.location ?? ""}`);
}

// Every admin server action, called directly by its id from the build (the way a script would), logged out and as a student.
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, ".next/server/server-reference-manifest.json"), "utf8")).node;
const adminActions = Object.entries(manifest).filter(([, a]) => /app\/actions\/(classes|questions|review|students|subjects|topical)\.ts$/.test(a.filename ?? ""));
note(adminActions.length >= 12 ? "INFO" : "FAIL", `found ${adminActions.length} admin server actions in the build`);
// Are the action ids sitting in publicly served files? (an attacker could scrape them)
{
  const staticText = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js")) staticText.push(fs.readFileSync(p, "utf8"));
    }
  };
  walk(path.join(ROOT, ".next/static"));
  const all = staticText.join("\n");
  const exposed = adminActions.filter(([id]) => all.includes(id)).length;
  note("INFO", `${exposed} of ${adminActions.length} admin action ids appear in files under /_next/static (a determined attacker can read them)`, "so the ONLY protection is the check inside each action");
}
const before = await fingerprint();
let through = 0;
for (const [who, headers] of [["logged out", {}], ["as a student", { cookie: studentCookie }]]) {
  for (const [id, a] of adminActions) {
    const page = Object.keys(a.workers).find((w) => /^app\/admin\//.test(w))?.replace(/^app/, "").replace(/\/page$/, "").replace(/\[\w+\]/g, "1") ?? "/admin";
    const m = multipart([[`$ACTION_ID_${id}`, ""], ["name", "RED TEAM"], ["student_id", "1"], ["class_id", "1"], ["answer_id", "1"], ["mark", "99"], ["feedback", "hacked"], ["id", "1"], ["subject_id", "1"], ["topic", "RED TEAM"], ["question", "RED TEAM?"], ["level", "AS"], ["type", "long"], ["max_marks", "3"], ["marking_scheme", "x"]]);
    const r = await raw(page, { method: "POST", body: m.body, headers: { ...m.headers, ...headers } });
    const expected = who === "logged out" ? /\/login$/ : /\/dashboard$/;
    const refused = (r.status === 303 || r.status === 307) && expected.test(r.headers.location ?? "");
    if (!refused) {
      through++;
      note("FAIL", `${who}: action ${a.exportedName} POST ${page}`, `status ${r.status} ${(r.headers.location ?? r.body.slice(0, 80)).toString()}`);
    }
  }
}
note(through === 0 ? "PASS" : "FAIL", `all ${adminActions.length} admin actions refused ${adminActions.length * 2} direct calls (logged out + student)`);
note((await fingerprint()) === before ? "PASS" : "FAIL", "the database is byte-for-byte unchanged after all of those calls");

// Student actions as a logged-out visitor, by the JSON calling style the browser uses for autosave and finish.
{
  const save = Object.entries(manifest).find(([, a]) => a.exportedName === "saveAnswerAction")[0];
  const finish = Object.entries(manifest).find(([, a]) => a.exportedName === "finishAttemptAction")[0];
  const call = (id, args, headers = {}) => raw("/test/1", { method: "POST", headers: { "next-action": id, accept: "text/x-component", "content-type": "text/plain;charset=UTF-8", ...headers }, body: JSON.stringify(args) });
  const a = await call(save, [1, 1, "x", 1]);
  note(/"reason":"login"/.test(a.body) ? "PASS" : "FAIL", "logged out: autosave action answers 'login' and saves nothing", a.body.replace(/\s+/g, " ").slice(0, 90));
  const f = await call(finish, [1]);
  note(f.status === 303 || /NEXT_REDIRECT|login/.test(f.body) || f.status === 307 ? "PASS" : "FAIL", "logged out: finish action redirects to login", `${f.status} ${f.headers["x-action-redirect"] ?? ""}`);
  const bogus = await call("00000000000000000000000000000000000000ff", [1]);
  note(bogus.status === 404 || bogus.status === 400 || bogus.status === 500 ? "PASS" : "INFO", "an unknown action id is rejected", `${bogus.status}`);
  note(!/Error:|at \S+ \(|node_modules|\/Users\//.test(bogus.body) ? "PASS" : "FAIL", "...and the error shows no stack trace or file path");
}

// =====================================================================================================================
console.log("\n== 13. session behaviour over HTTP");
note(/HttpOnly/i.test(studentFlags) ? "PASS" : "FAIL", "cookie is HttpOnly", studentFlags);
note(/SameSite=lax/i.test(studentFlags) ? "PASS" : "FAIL", "cookie is SameSite=Lax");
note(/Secure/i.test(studentFlags) ? "PASS" : "FAIL", "cookie is Secure (production build)");
note(/Path=\//i.test(studentFlags) ? "PASS" : "FAIL", "cookie path is /");
const maxAge = Number(/Max-Age=(\d+)/i.exec(studentFlags)?.[1] ?? 0);
note(maxAge > 0 && maxAge <= 12 * 3600 ? "PASS" : "GAP", "cookie lifetime suits a shared school computer", `${maxAge} s = ${(maxAge / 86400).toFixed(1)} days`);
{
  const d = await raw("/dashboard", { headers: { cookie: studentCookie } });
  const cc = d.headers["cache-control"] ?? "";
  note(d.status === 200 ? "PASS" : "FAIL", "logged in: /dashboard opens", `${d.status}`);
  note(/no-store|private/.test(cc) ? "PASS" : "FAIL", "personal pages are not cacheable by shared caches / the back button", cc);
  const pic = await raw("/api/question-images/1", { headers: { cookie: studentCookie } });
  note("INFO", "question picture cache header", pic.headers["cache-control"] ?? `(status ${pic.status})`);
}
{
  // Log out in the browser, then replay the copied cookie.
  const logoutPage = await raw("/dashboard", { headers: { cookie: studentCookie } });
  const logoutForm = /<form[^>]*>(?:(?!<\/form>)[\s\S])*Log out[\s\S]*?<\/form>/i.exec(logoutPage.body)?.[0] ?? "";
  const fields = hiddenInputs(logoutForm);
  const m = multipart(fields);
  const out = await raw("/dashboard", { method: "POST", body: m.body, headers: { ...m.headers, cookie: studentCookie } });
  const cleared = out.setCookie.some((c) => /^session=;|Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c));
  note(cleared ? "PASS" : "INFO", "Log out asks the browser to delete the cookie", `${out.status}`);
  const replay = await raw("/dashboard", { headers: { cookie: studentCookie } });
  note(replay.status === 200 ? "FAIL" : "PASS", "a COPY of the cookie stops working after Log out", replay.status === 200 ? "still logged in after logout (the token is valid until it expires)" : `${replay.status}`);
}

// =====================================================================================================================
console.log("\n== cross-site posts and giant bodies (server actions)");
{
  const login = await raw("/login");
  const fields = [...hiddenInputs(login.body), ["email", "nobody@redteam.test"], ["password", "wrong-password-1"]];
  const m = multipart(fields);
  const same = await raw("/login", { method: "POST", body: m.body, headers: { ...m.headers, origin: BASE } });
  const evil = await raw("/login", { method: "POST", body: m.body, headers: { ...m.headers, origin: "https://evil.example" } });
  const nul = await raw("/login", { method: "POST", body: m.body, headers: { ...m.headers, origin: "null" } });
  note(same.status === 200 && /Wrong email or password/.test(same.body) ? "INFO" : "INFO", "same-origin form post (control)", `${same.status}`);
  note(evil.status >= 400 || !/Wrong email or password/.test(evil.body) ? "PASS" : "FAIL", "a form post from another website (Origin: https://evil.example) is refused", `${evil.status}`);
  note(nul.status >= 400 || !/Wrong email or password/.test(nul.body) ? "PASS" : "FAIL", "a form post with Origin: null is refused", `${nul.status}`);
}
for (const mb of [1, 5, 20, 31]) {
  const login = await raw("/login");
  const fields = [...hiddenInputs(login.body), ["email", "nobody@redteam.test"], ["password", "x".repeat(10)], ["filler", "A".repeat(mb * 1024 * 1024)]];
  const m = multipart(fields);
  const r = await raw("/login", { method: "POST", body: m.body, headers: m.headers });
  const taken = r.status === 200 && /Wrong email or password/.test(r.body);
  note(mb <= 1 || !taken ? "INFO" : "FAIL", `LOGGED-OUT visitor posts a ${mb} MB body to the login form`, `status ${r.status}, ${r.ms} ms, ${taken ? "ACCEPTED and processed" : "refused/other"}`);
}

// =====================================================================================================================
console.log("\n== rate limits and spoofed addresses (over HTTP)");
{
  // 70 wrong class codes, every one claiming to come from a different address.
  let blocked = 0;
  for (let i = 0; i < 70; i++) {
    const reg = await raw("/register");
    const fields = [...hiddenInputs(reg.body), ["name", "G"], ["email", `spoof${i}@redteam.test`], ["password", "password-1234"], ["code", `wrong-${i}`], ["classId", "1"]];
    const m = multipart(fields);
    const r = await raw("/register", { method: "POST", body: m.body, headers: { ...m.headers, "x-forwarded-for": `198.51.100.${i + 1}` } });
    if (/Too many failed attempts/.test(r.body)) blocked++;
  }
  note(blocked > 0 ? "PASS" : "FAIL", "class-code guessing cannot dodge the limit by changing x-forwarded-for", `${blocked} of 70 spoofed-address guesses were blocked`);
  let blockedOne = 0;
  for (let i = 0; i < 70; i++) {
    const reg = await raw("/register");
    const fields = [...hiddenInputs(reg.body), ["name", "G"], ["email", `one${i}@redteam.test`], ["password", "password-1234"], ["code", `wrong-${i}`], ["classId", "1"]];
    const m = multipart(fields);
    const r = await raw("/register", { method: "POST", body: m.body, headers: { ...m.headers, "x-forwarded-for": "198.51.100.200" } });
    if (/Too many failed attempts/.test(r.body)) blockedOne++;
  }
  note(blockedOne > 0 ? "PASS" : "FAIL", "(control) the same 70 guesses from ONE address ARE blocked", `${blockedOne} blocked`);
}
{
  const t = Date.now();
  let ok = 0;
  const burst = await Promise.all(Array.from({ length: 150 }, () => raw("/api/attempts/1/status", { headers: { cookie: studentCookie } })));
  for (const r of burst) if (r.status === 429) ok++;
  note(ok > 0 ? "PASS" : "GAP", "results-page status polling is rate limited", `${ok} of 150 rapid polls got HTTP 429, took ${Date.now() - t} ms`);
}

// =====================================================================================================================
const failed = results.filter((r) => r.status === "FAIL");
const gaps = results.filter((r) => r.status === "GAP");
console.log(`\nLIVE PROBE SUMMARY: ${results.filter((r) => r.status === "PASS").length} blocked (PASS), ${failed.length} attacks succeed or checks failed (FAIL), ${gaps.length} hardening gaps (GAP)`);
for (const f of [...failed, ...gaps]) console.log(`  ${f.status}  ${f.id}${f.detail ? `  -- ${f.detail}` : ""}`);
fs.writeFileSync(process.env.PROBE_OUT ?? path.join(ROOT, "tests/security/live-probe-last-run.json"), JSON.stringify(results, null, 1));
await db.end();
process.exit(0);
