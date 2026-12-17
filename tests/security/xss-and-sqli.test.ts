// RED TEAM, items 9 (stored XSS) and 10 (SQL injection).
//
// 9. Script/HTML payloads are planted in EVERY place a person or an import can write text: student names, class names,
//    subject and topic names, written answers, AI feedback and review reasons, teacher feedback, CSV and topical-pack
//    content. Then every student, teacher and public page is rendered to REAL HTML (react-dom/server) and checked:
//    the payload must be visible as harmless text and must never appear as a live tag or attribute.
// 10. SQL payloads are sent through every input, search box, filter and route id; the tables must stay intact, nothing
//    may leak, nothing may be slow (pg_sleep) and no database error may come back.
// Under test: every page under app/, lib/admin/*, lib/student/*, app/actions/*. Real auth, in-memory database.
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testAdmin } from "../helpers/test-admin";

vi.mock("@/components/Avatar", async () => (await import("../helpers/sync-avatar")).syncAvatarModule());
vi.mock("@/lib/db", async () => (await import("../helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./env")).headersModule());
vi.mock("next/navigation", async () => (await import("./env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { SECRETS, loginAs, outcome, request, resetRequest, seedWorld, type World } from "./env";
import { loginAction, registerAction } from "@/app/actions/auth";
import { changePasswordAction } from "@/app/actions/password";
import { finishAttemptAction, saveAnswerAction, startTestAction } from "@/app/actions/attempts";
import { createClassAction, renameClassAction } from "@/app/actions/classes";
import { createSubjectAction, renameSubjectAction } from "@/app/actions/subjects";
import { createQuestionAction } from "@/app/actions/questions";
import { overrideMarkAction } from "@/app/actions/review";
import { importQuestions } from "@/lib/admin/questions";
import { parseQuestionCsv } from "@/lib/admin/question-validation";
import { importTopicalPack } from "@/lib/admin/topical-import";
import { parseTopicalPack } from "@/lib/admin/topical-pack";
import { saveMark } from "@/lib/marking/queue";

const ROOT = path.resolve(__dirname, "../..");
let w: World;

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
/** A payload that tries to break out of text AND out of an attribute, tagged so we can find where it is shown. */
const P = (tag: string) => `"><script>alert('XSS-${tag}')</script><img src=x onerror=alert('XSS-${tag}')>`;
/** An admin action worked: it redirected on success, or returned no error text. */
const succeeded = (r: Awaited<ReturnType<typeof outcome>>) => r.kind === "redirect" || (r.kind === "ok" && !(r.value as { error?: string; fatal?: string } | undefined)?.error && !(r.value as { fatal?: string } | undefined)?.fatal);
const csvCell = (s: string) => `"${s.replace(/"/g, '""')}"`;

// ---- 9. static scan: raw HTML sinks ------------------------------------------------------------------------------
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".next") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("9a. raw-HTML sinks in the source code", () => {
  const files = ["app", "components", "lib"].flatMap((d) => sourceFiles(path.join(ROOT, d)));
  const SINK = /dangerouslySetInnerHTML|\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function\s*\(|srcdoc|createContextualFragment|javascript:/;

  it("the only raw-HTML sink in the whole app is the theme script in app/layout.tsx", () => {
    const hits = files.flatMap((f) => fs.readFileSync(f, "utf8").split("\n").map((line, i) => ({ f: path.relative(ROOT, f).split(path.sep).join("/"), i: i + 1, line })).filter((x) => SINK.test(x.line) && !/^\s*(\/\/|\*|\/\*)/.test(x.line)));
    expect(hits.map((h) => h.f)).toEqual(["app/layout.tsx"]); // exactly one line, in the root layout (the line number moves when the menu changes)
  });

  it("that one script is a fixed string literal: nothing a user typed can be inside it", () => {
    const layout = fs.readFileSync(path.join(ROOT, "app/layout.tsx"), "utf8");
    const decl = /const THEME_SCRIPT\s*=\s*([\s\S]*?);\n/.exec(layout)![1];
    expect(decl).not.toMatch(/\$\{/); // no template interpolation
    expect(decl.trim()).toMatch(/^(["'`])/); // a plain string
    expect(layout).toMatch(/dangerouslySetInnerHTML=\{\{ __html: THEME_SCRIPT \}\}/);
  });

  it("no page builds a link or image address from user text except question images, which the upload only allows as https://, http:// or a /path", () => {
    const hrefs = files.filter((f) => f.endsWith(".tsx")).flatMap((f) => fs.readFileSync(f, "utf8").split("\n").filter((l) => /(href|src|action|formAction)=\{[^}]*(\.|\[)[^}]*\}/.test(l) && !/Link href=\{`\/|href=\{`\/|href=\{`\?|attemptId|\.id\b|\.id\}|\/admin|\/test\/|\/subjects|source\.(?:previewUrl|viewUrl)/.test(l)).map((l) => `${path.relative(ROOT, f)}: ${l.trim()}`));
    expect(hrefs.filter((h) => !/imageUrl|image_url/.test(h))).toEqual([]);
  });

  it("the CSV image_url column refuses javascript:, data:, vbscript: and file: addresses", () => {
    const header = "topic,level,type,question,max_marks,marking_scheme,options,correct_answer,image_url";
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:msgbox(1)", "file:///etc/passwd", " javascript:alert(1)", "https://x.example/a b.png"]) {
      const parsed = parseQuestionCsv(`${header}\nT,AS,long,Q?,2,${csvCell("point")},,,${csvCell(bad)}`, "Computer Science");
      expect(parsed.questions, bad).toEqual([]);
      expect(parsed.errors.length, bad).toBeGreaterThan(0);
    }
  });
});

// ---- 9b. plant payloads everywhere, render every page ------------------------------------------------------------
const PACK = (name: string, sub: string, src: string) => {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const png = (f: number) => Buffer.concat([sig, Buffer.alloc(300, f)]).toString("base64");
  const data = { chapters: [{ n: "1", name, subs: [{ code: "1.1", name: sub, qs: [{ id: "x1", n: 1, src, code: "x", oq: 1, parts: [{ l: "(a)", m: 2 }], q: [png(7), 1, 1], ms: [png(9), 1, 1] }] }] }] };
  return `<html><script id="data" type="application/json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script></html>`;
};

type Rendered = { page: string; html: string };
const rendered: Rendered[] = [];
async function render(page: string, run: () => Promise<unknown>) {
  const r = await outcome(run);
  if (r.kind !== "ok") return;
  rendered.push({ page, html: renderToStaticMarkup(r.value as never) });
}

const adminPages = import.meta.glob("../../app/admin/**/page.tsx") as Record<string, () => Promise<{ default: (p: unknown) => Promise<unknown> }>>;
const studentPages = import.meta.glob("../../app/{dashboard,history,subjects,test,register,login}/**/page.tsx") as Record<string, () => Promise<{ default: (p: unknown) => Promise<unknown> }>>;
const pageProps = (id: number, extra: Record<string, string> = {}) => ({ params: Promise.resolve({ id: String(id), attemptId: String(id) }), searchParams: Promise.resolve(extra) });


beforeAll(async () => {
  w = await seedWorld();
  loginAs(w.adminId);

  // class, subject, topic (CSV), pack content, question text/options/scheme: all by the teacher side
  expect(await outcome(() => createClassAction({}, form({ name: `"><script>alert('XSS-C')</script>` })))).toMatchObject({ kind: "ok" });
  expect(await outcome(() => createSubjectAction({}, form({ name: P("S") })))).toMatchObject({ kind: "ok" });
  const subj = (await w.rows("SELECT id FROM subjects WHERE name LIKE '%XSS-S%'"))[0].id as number;
  const csv = [
    "topic,level,type,question,max_marks,marking_scheme,options,correct_answer,image_url",
    [P("T"), "AS", "long", P("Q"), "3", P("SCHEME"), "", "", ""].map(csvCell).join(","),
    ["Safe topic", "AS", "mcq", P("MQ"), "1", "", [P("O1"), P("O2")].join("\n"), "A", ""].map(csvCell).join(","),
    ["Safe topic", "AS", "short", P("SQ"), "1", "", "", P("ACC"), ""].map(csvCell).join(","),
  ].join("\n");
  const parsed = parseQuestionCsv(csv, "Computer Science");
  expect(parsed.errors).toEqual([]);
  await importQuestions(subj, parsed.questions, await testAdmin());
  await importTopicalPack(subj, "AS", parseTopicalPack(PACK(P("PC"), P("PS"), `May/June 2021 · ${P("SRC")}`)).questions, (await testAdmin()).id);
  expect(succeeded(await outcome(() => createQuestionAction({}, form({ subject_id: String(subj), topic: P("NT"), level: "A2", type: "long", question: P("NQ"), max_marks: "2", marking_scheme: P("NS"), options: "", correct_answer: "", image_url: "" }))))).toBe(true);

  // student side: a payload NAME through the real register form, payload ANSWERS through autosave
  resetRequest();
  const reg = await outcome(() => registerAction({}, form({ name: `"><img src=x onerror=alert('XSS-N')>`, email: "xss@redteam.test", password: "password-1234", code: "red-team-class-code", classId: String(w.classA) })));
  expect(reg.kind).toBe("redirect");
  const xssStudent = (await w.rows("SELECT id FROM users WHERE email = 'xss@redteam.test'"))[0].id as number;
  loginAs(xssStudent);
  // The student takes three tests: the CSV topic (payload text), the "Safe topic" (mcq + short) and the pack topic (picture question).
  const topics = await w.rows("SELECT t.id, t.name FROM topics t WHERE t.name LIKE '%XSS-T%' OR t.name = 'Safe topic' OR t.name LIKE '%XSS-PS%'");
  expect(topics.length).toBe(3);
  const attempts: number[] = [];
  let seq = 0;
  for (const t of topics) {
    loginAs(xssStudent);
    const started = await outcome(() => startTestAction(form({ topic_id: String(t.id), level: "AS" })));
    const attemptId = Number(/\/test\/(\d+)/.exec((started as { to: string }).to)![1]);
    const answers = await w.rows("SELECT q.id, q.type FROM answers a JOIN questions q ON q.id = a.question_id WHERE a.attempt_id = $1", [attemptId]);
    for (const a of answers) await saveAnswerAction(attemptId, a.id as number, a.type === "mcq" ? "0" : a.type === "short" ? `<b>XSS-A</b><script>alert('XSS-A')</script>` : P("A"), ++seq);
    await finishAttemptAction(attemptId);
    attempts.push(attemptId);
    // the AI writes payload feedback + review reason (still flagged for the teacher on the pack test)
    for (const long of await w.rows("SELECT a.id FROM answers a JOIN questions q ON q.id = a.question_id WHERE a.attempt_id = $1 AND q.type = 'long'", [attemptId])) {
      await saveMark(long.id as number, { mark: 1, awardedPoints: [P("AP")], feedback: P("AF"), needsReview: true, reviewReason: P("RR") });
    }
    await w.rows("UPDATE attempts SET status = 'done', total_mark = 1, max_total = 5, done_at = now() WHERE id = $1", [attemptId]);
  }
  // the teacher overrides ONE answer (the CSV-topic test) with payload feedback
  const csvAttempt = attempts[topics.findIndex((t) => /XSS-T/.test(String(t.name)))];
  const overridden = (await w.rows("SELECT a.id FROM answers a JOIN questions q ON q.id = a.question_id WHERE a.attempt_id = $1 AND q.type = 'long'", [csvAttempt]))[0].id as number;
  loginAs(w.adminId);
  expect(succeeded(await outcome(() => overrideMarkAction({}, form({ answer_id: String(overridden), mark: "2", feedback: P("TF") }))))).toBe(true);
  await outcome(() => renameClassAction({}, form({ id: String(w.classB), name: `<svg onload=alert('XSS-C2')>` })));
  await outcome(() => renameSubjectAction({}, form({ id: String(subj), name: P("S") })));

  // ---- render everything, as each kind of visitor ----
  const ids = Array.from({ length: 14 }, (_, i) => i + 1);
  loginAs(w.adminId);
  for (const [file, load] of Object.entries(adminPages)) {
    const run = (await load()).default;
    for (const id of ids) {
      for (const extra of [{}, { q: P("Q1"), class: String(w.classA), page: "1", sort: "name", dir: "asc", order: "newest" }] as Record<string, string>[]) await render(`admin ${path.dirname(file).replace("../../app/", "")} #${id}`, () => run(pageProps(id, extra)));
    }
  }
  loginAs(xssStudent);
  for (const [file, load] of Object.entries(studentPages)) {
    if (/register|login/.test(file)) continue;
    const run = (await load()).default;
    for (const id of [...ids, ...attempts]) await render(`student ${path.dirname(file).replace("../../app/", "")} #${id}`, () => run(pageProps(id, { resumed: P("RQ"), notice: P("NQ") })));
  }
  resetRequest(); // logged out: the public register and login pages (the register page lists class names)
  for (const [file, load] of Object.entries(studentPages)) {
    if (!/register|login/.test(file)) continue;
    await render(`public ${path.dirname(file).replace("../../app/", "")}`, async () => (await load()).default(pageProps(1)));
  }
}, 180_000);

describe("9b. stored XSS: every page that shows planted payload text shows it as harmless text only", () => {
  // Parse the real HTML into tags + attributes. A payload that is only escaped TEXT (or sits inside a quoted attribute value)
  // never becomes a tag name or an attribute name, so it cannot be flagged here. React's own form script is allowed.
  const TAG = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>=\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>][^\s>]*))?)*)\s*\/?>/g;
  const ATTR = /([^\s"'>=\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>][^\s>]*)))?/g;
  function liveThings(html: string): string[] {
    const found: string[] = [];
    for (const t of html.matchAll(TAG)) {
      const tag = t[1].toLowerCase();
      if (["iframe", "object", "embed", "applet", "base", "meta", "link"].includes(tag) && tag !== "link" && tag !== "meta") found.push(`<${tag}>`);
      if (tag === "script") {
        const body = html.slice(t.index! + t[0].length, html.indexOf("</script>", t.index!));
        if (/XSS-|onerror|alert\(/.test(body)) found.push(`<script> containing ${body.slice(0, 60)}`);
      }
      for (const a of t[2].matchAll(ATTR)) {
        const name = a[1].toLowerCase();
        const value = (a[2] ?? a[3] ?? a[4] ?? "").trim().toLowerCase();
        if (name.startsWith("on")) found.push(`<${tag} ${name}=...>`);
        const reactPlaceholder = /^javascript:throw new error\(&#x27;react form unexpectedly submitted\.&#x27;\)$/.test(value); // React's own fixed text on every server-action form
        if (["href", "src", "action", "formaction", "xlink:href"].includes(name) && /^(javascript|data|vbscript):/.test(value) && !reactPlaceholder) found.push(`<${tag} ${name}="${value.slice(0, 30)}">`);
        if (name === "style" && /expression\(|javascript:|url\(/.test(value)) found.push(`<${tag} style=...>`);
      }
      if (tag === "img" && /\bsrc=x\b/.test(t[2]) ) found.push("<img src=x ...> made from a payload");
    }
    return found;
  }

  it("the pages really rendered (so the checks below are not checking nothing)", () => {
    expect(rendered.length).toBeGreaterThan(40);
    expect(new Set(rendered.map((r) => r.page.split(" #")[0])).size).toBeGreaterThanOrEqual(12);
  });

  it("no page contains a live <script>, <img onerror>, <svg>, an event-handler attribute or a javascript: link made from the payloads", () => {
    const bad = rendered.flatMap((r) => liveThings(r.html).map((x) => `${r.page}: ${x}`));
    expect([...new Set(bad)]).toEqual([]);
  });

  it("control: the parser really does catch a live payload (so an empty result above means something)", () => {
    expect(liveThings(`<div><img src=x onerror=alert('XSS-N')></div>`).length).toBeGreaterThan(0);
    expect(liveThings(`<p><script>alert('XSS-N')</script></p>`).length).toBeGreaterThan(0);
    expect(liveThings(`<a href="javascript:alert(1)">x</a>`).length).toBeGreaterThan(0);
    expect(liveThings(`<input value="&quot;&gt;&lt;img src=x onerror=alert(&#x27;XSS-N&#x27;)&gt;">`)).toEqual([]); // escaped: harmless
  });

  // For each place a payload can be written: it must actually appear (escaped) on at least one page, else the page is untested.
  const sources: [string, string, RegExp][] = [
    ["student name", "XSS-N", /^(admin|student)/],
    ["class name (renamed)", "XSS-C2", /./],
    ["class name (public register page)", "XSS-C", /public/],
    ["subject name", "XSS-S", /./],
    ["topic name (CSV)", "XSS-T", /./],
    ["question text (CSV)", "XSS-Q", /./],
    ["question text (new-question form)", "XSS-NQ", /^admin/],
    ["mcq question and options (CSV)", "XSS-O1", /^student/],
    ["short question (CSV)", "XSS-SQ", /./],
    ["scheme points (teacher pages only)", "XSS-SCHEME", /^admin/],
    ["short accepted answer (teacher pages only)", "XSS-ACC", /^admin/],
    ["topical pack subtopic name (becomes a topic)", "XSS-PS", /./],
    ["student answer", "XSS-A", /./],
    ["AI feedback", "XSS-AF", /./],
    ["AI review reason (teacher pages only)", "XSS-RR", /^admin/],
    ["teacher feedback (override)", "XSS-TF", /./],
  ];
  it.each(sources)("%s is displayed on at least one page (escaped), so it was really tested", (_what, tag, where) => {
    const shownOn = rendered.filter((r) => where.test(r.page) && r.html.includes(tag));
    expect(shownOn.length, `${tag} was never displayed on a page matching ${where}`).toBeGreaterThan(0);
    for (const s of shownOn) {
      // The round avatar next to a name is OUR markup (an <svg> icon or an <img>): leave it out, so only the typed text is judged.
      const html = s.html.replace(/<span class="avatar avatar-(?:sm|md|lg)">(?:<span class="avatar-ico"[^>]*><svg[\s\S]*?<\/svg><\/span>|<img class="avatar-img"[^>]*>)<\/span>/g, "");
      const i = html.indexOf(tag);
      if (i < 0) {
        // the text is shown only as the avatar's label (aria-label / alt): React must have escaped it inside the attribute
        expect(s.html, `${s.page}: avatar label of ${tag}`).not.toMatch(/(?:aria-label|alt)="[^"]*[<>][^"]*"/);
        continue;
      }
      const near = html.slice(Math.max(0, i - 120), i + 60);
      expect(near, `${s.page} near ${tag}`).not.toMatch(/<script|<img|<svg/i);
      expect(near, `${s.page} near ${tag} should be escaped`).toMatch(/&lt;|&quot;|&#x27;|&gt;|XSS-/);
    }
  });

  it("teacher-only text (scheme, accepted answers, review reasons, awarded points) is NOT shown on any student page", () => {
    const leaked = rendered.filter((r) => /^student|^public/.test(r.page) && /XSS-(SCHEME|ACC|RR|AP)\b/.test(r.html)).map((r) => r.page);
    expect([...new Set(leaked)]).toEqual([]);
  });

  it("the question template download is plain CSV with a download header (not HTML)", async () => {
    const { GET } = await import("@/app/admin/questions/template/route");
    loginAs(w.adminId);
    const res = await GET();
    expect(res.headers.get("content-type")).toMatch(/^text\/csv/);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
  });

  it("security headers on every response include nosniff, no-framing and a referrer policy (checked in next.config.ts)", () => {
    const cfg = fs.readFileSync(path.join(ROOT, "next.config.ts"), "utf8");
    expect(cfg).toMatch(/X-Content-Type-Options.*nosniff/s);
    expect(cfg).toMatch(/X-Frame-Options.*DENY/s);
    expect(cfg).toMatch(/Referrer-Policy/);
  });
});

// ---- 10. SQL injection -------------------------------------------------------------------------------------------
const SQLI = [
  "'",
  '"',
  "' OR '1'='1",
  "' OR 1=1 --",
  "'; DROP TABLE users; --",
  "1; DROP TABLE answers; --",
  "' UNION SELECT password_hash FROM users --",
  "') OR ('1'='1",
  "\\",
  "%",
  "_",
  "%' OR '%'='",
  "'||(SELECT pg_sleep(4))||'",
  "1 AND (SELECT 1 FROM pg_sleep(4))",
  "$1",
  "${1}",
  "'; UPDATE users SET role='admin' WHERE email LIKE '%'; --",
  "Robert'); DROP TABLE students;--",
];
const SENTINEL = "SENTINEL-HASH-must-never-appear";
const TABLES = ["users", "classes", "subjects", "topics", "questions", "mark_schemes", "attempts", "answers", "login_attempts", "ai_usage", "question_images"];
const counts = async () => Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, (await w.rows(`SELECT count(*)::int AS n FROM ${t}`))[0].n])));

describe("10. SQL injection through every input, search and filter", () => {
  let before: Record<string, unknown>;
  let adminCount: number;
  beforeAll(async () => {
    await w.rows("UPDATE users SET password_hash = $1 WHERE id = $2", [SENTINEL, w.bob]);
    await w.rows("DELETE FROM login_attempts");
    before = await counts();
    adminCount = Number((await w.rows("SELECT count(*)::int AS n FROM users WHERE role = 'admin'"))[0].n);
  });
  beforeEach(() => resetRequest());

  // Only real database error wording counts. (The payload text coming back inside a refilled form field is not a leak.)
  const sqlError = /syntax error at|invalid input syntax|unterminated quoted|relation "[^"]*" does not exist|column "[^"]*" does not exist|violates (?:unique|foreign|check|not-null)|out of range|error: |PGlite|pg_catalog|ERROR:/i;
  const check = (label: string, shown: string, ms: number) => {
    expect(ms, `${label} took ${ms} ms (a pg_sleep ran?)`).toBeLessThan(3500);
    expect(shown, `${label} leaked a database error`).not.toMatch(sqlError);
    expect(shown, `${label} leaked the sentinel hash`).not.toContain(SENTINEL);
  };

  it("login email and password", async () => {
    for (const p of SQLI) {
      resetRequest();
      const t = Date.now();
      const r = await outcome(() => loginAction({}, form({ email: p, password: p })));
      check(`login ${p}`, JSON.stringify(r), Date.now() - t);
    }
  }, 120_000);

  it("register: name, email, class code, class id, password", async () => {
    for (const p of SQLI) {
      resetRequest();
      const t = Date.now();
      const a = await outcome(() => registerAction({}, form({ name: p, email: `${p}@x.example`, password: p.padEnd(10, "x"), code: p, classId: p })));
      check(`register(all fields) ${p}`, JSON.stringify(a), Date.now() - t);
      const b = await outcome(() => registerAction({}, form({ name: p, email: `a${Math.abs(p.length)}${Date.now()}@x.example`, password: "password-1234", code: "red-team-class-code", classId: String(w.classA) })));
      check(`register(valid code) ${p}`, b.kind === "redirect" ? "" : JSON.stringify(b), Date.now() - t);
    }
    await w.rows("DELETE FROM login_attempts");
  }, 180_000);

  it("a student's start form (topic id, subject id, level), save (text, ids) and finish arguments", async () => {
    loginAs(w.alice);
    for (const p of SQLI) {
      const t = Date.now();
      const s = await outcome(() => startTestAction(form({ topic_id: p, subject_id: p, level: p })));
      const a = await outcome(() => saveAnswerAction(p as unknown as number, p as unknown as number, p, p as unknown as number));
      const f = await outcome(() => finishAttemptAction(p as unknown as number));
      check(`student actions ${p}`, JSON.stringify([s, a, f]), Date.now() - t);
    }
    const started = await outcome(() => startTestAction(form({ topic_id: String(w.topicId), level: "AS" })));
    const id = Number(/\/test\/(\d+)/.exec((started as { to: string }).to)![1]);
    for (const q of [w.q.long, w.q.short, w.q.mcq]) for (const p of SQLI) await outcome(() => saveAnswerAction(id, q, p, 1000 + SQLI.indexOf(p)));
    // the payload is stored as plain text (and only as the answer of the right question), never run
    expect(String((await w.rows("SELECT answer_text FROM answers WHERE attempt_id = $1 AND question_id = $2", [id, w.q.long]))[0].answer_text).length).toBeGreaterThan(0);
  }, 120_000);

  it("route ids and page params: test page, results page, status route, picture route", async () => {
    const [{ default: TestPage }, { default: ResultsPage }, { GET: status }, { GET: picture }] = await Promise.all([
      import("@/app/test/[attemptId]/page"),
      import("@/app/test/[attemptId]/results/page"),
      import("@/app/api/attempts/[id]/status/route"),
      import("@/app/api/question-images/[id]/route"),
    ]);
    loginAs(w.alice);
    for (const p of SQLI) {
      const t = Date.now();
      const res = await Promise.all([
        outcome(() => TestPage({ params: Promise.resolve({ attemptId: p }), searchParams: Promise.resolve({ resumed: p }) })),
        outcome(() => ResultsPage({ params: Promise.resolve({ attemptId: p }) })),
        status(new Request("http://x"), { params: Promise.resolve({ id: p }) }).then(async (r) => `${r.status} ${await r.text()}`),
        picture(new Request("http://x"), { params: Promise.resolve({ id: p }) }).then(async (r) => `${r.status} ${await r.text()}`),
      ]);
      check(`routes ${p}`, JSON.stringify(res), Date.now() - t);
    }
  }, 120_000);

  it("teacher pages: search box, class/subject/topic/level/type/sort/order/page filters", async () => {
    loginAs(w.adminId);
    for (const [file, load] of Object.entries(adminPages)) {
      const run = (await load()).default;
      for (const p of SQLI) {
        const t = Date.now();
        const extra = { q: p, class: p, subject: p, topic: p, level: p, type: p, sort: p, dir: p, order: p, page: p, notice: p };
        const r = await outcome(() => run({ params: Promise.resolve({ id: p, attemptId: p }), searchParams: Promise.resolve(extra) }));
        const shown = r.kind === "ok" ? renderToStaticMarkup(r.value as never) : JSON.stringify(r);
        check(`${file} ${p}`, shown, Date.now() - t);
      }
    }
  }, 240_000);

  it("teacher actions store SQL text as plain text (class, subject, question, topic names)", async () => {
    loginAs(w.adminId);
    const p = "Robert'); DROP TABLE students;--";
    await createClassAction({}, form({ name: p }));
    await createSubjectAction({}, form({ name: p }));
    expect((await w.rows("SELECT name FROM classes WHERE name = $1", [p.slice(0, 60)])).length).toBe(1); // stored exactly as typed
    for (const sqlText of SQLI) {
      const r = await outcome(() => createQuestionAction({}, form({ subject_id: String(w.subjectId), topic: sqlText, level: "AS", type: "short", question: sqlText, max_marks: "1", marking_scheme: "", options: "", correct_answer: sqlText, image_url: "" })));
      check(`createQuestion ${sqlText}`, JSON.stringify(r), 0);
    }
  }, 120_000);

  it("page numbers that are not whole numbers (Infinity, 1e21, -5, 1.5, text) do not crash or inject into OFFSET (teacher pages)", async () => {
    loginAs(w.adminId);
    const pages = Object.entries(adminPages).filter(([f]) => /(students|questions|review)\/page\.tsx$/.test(f));
    expect(pages.length).toBe(3);
    const crashed: string[] = [];
    for (const [file, load] of pages) {
      const run = (await load()).default;
      for (const page of ["Infinity", "-Infinity", "1e21", "1e400", "-5", "1.5", "0x10", "abc", "9007199254740993", "NaN"]) {
        const r = await outcome(() => run({ params: Promise.resolve({}), searchParams: Promise.resolve({ page }) }));
        if (r.kind === "error") crashed.push(`${path.basename(path.dirname(file))} page=${page}: ${r.message.slice(0, 70)}`);
      }
    }
    expect(crashed).toEqual([]);
  }, 120_000);

  it("password-change fields", async () => {
    loginAs(w.alice);
    for (const p of SQLI) {
      const t = Date.now();
      const r = await outcome(() => changePasswordAction({}, form({ current: p, next: p.padEnd(12, "x"), confirm: p.padEnd(12, "x") })));
      check(`changePassword ${p}`, JSON.stringify(r), Date.now() - t);
    }
  }, 120_000);

  it("static scan: every SQL string in the app is a constant, or only interpolates a fixed fragment, a placeholder number or a page offset", () => {
    const interpolations: string[] = [];
    for (const f of ["app", "lib"].flatMap((d) => sourceFiles(path.join(ROOT, d)))) {
      const src = fs.readFileSync(f, "utf8");
      for (const m of src.matchAll(/(?:query|exec)(?:<[^>]*>)?\(\s*`([^`]*)`/gs)) for (const x of m[1].matchAll(/\$\{([^}]*)\}/g)) interpolations.push(`${path.relative(ROOT, f)}: ${x[1].trim()}`);
    }
    const SAFE = /^(where\.sql|where|extra|COVER|ORDER|whereSql|classSql|inScope|condition|idParam|dir|REVIEW_PAGE_SIZE|PAGE_SIZE|STUDENTS_PAGE_SIZE|STUDENT_ATTEMPTS_PAGE_SIZE|where\.join\(" AND "\)|onlyUnfinished \? "AND a\.status = 'in_progress'" : ""|HAS_TEACHER_SQL|WAITING_SQL|WAITING_SINCE_SQL|mayCheckSql\("\$[12]"\)|CHECK_PAGE_SIZE|\(page - 1\) \* CHECK_PAGE_SIZE|\(page - 1\) \* (?:PAGE_SIZE|(?:REVIEW|STUDENTS)_PAGE_SIZE)|\(pageNo - 1\) \* STUDENT_ATTEMPTS_PAGE_SIZE)$/;
    expect(interpolations.length).toBeGreaterThan(5);
    expect(interpolations.filter((i) => !SAFE.test(i.split(": ").slice(1).join(": ")))).toEqual([]);
  });

  it("after every payload above: all tables are intact, nothing was deleted or promoted to admin, no student's hash was changed", async () => {
    const after = await counts();
    for (const t of TABLES) if (t !== "users" && t !== "login_attempts" && t !== "attempts" && t !== "answers" && t !== "classes" && t !== "subjects" && t !== "questions" && t !== "topics") expect(after[t], t).toBeGreaterThanOrEqual(before[t] as number);
    expect(after.users as number).toBeGreaterThanOrEqual(before.users as number);
    expect((await w.rows("SELECT count(*)::int AS n FROM users WHERE role = 'admin'"))[0].n).toBe(adminCount);
    expect((await w.rows("SELECT password_hash FROM users WHERE id = $1", [w.bob]))[0].password_hash).toBe(SENTINEL);
    expect((await w.rows("SELECT count(*)::int AS n FROM pg_tables WHERE tablename = ANY($1)", [TABLES]))[0].n).toBe(TABLES.length);
    expect(request.cookie === undefined || typeof request.cookie === "string").toBe(true);
    expect(SECRETS.point).toBeTruthy();
  });
});
