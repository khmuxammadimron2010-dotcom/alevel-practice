// The load-test tools (load-test/): the seed and cleanup scripts, their safety rules, and the k6 script's
// copy of the protocol. All on an in-memory database; nothing real is touched and k6 is not needed.
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { verifyPassword } from "@/lib/password";
import {
  DEFAULT_PASSWORD,
  LOAD_CLASS,
  LOAD_EMAIL_DOMAIN,
  LOAD_SUBJECT,
  checkDatabaseIsThrowaway,
  emailFor,
  makePasswordHash,
  removeLoadTest,
  seedLoadTest,
} from "../load-test/lib.mjs";
import * as protocol from "../load-test/protocol.mjs";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

async function freshDb(): Promise<PGlite> {
  const db = new PGlite();
  const dir = path.join(ROOT, "migrations");
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await db.exec(fs.readFileSync(path.join(dir, f), "utf8"));
  return db;
}
const count = async (db: PGlite, sql: string, params: unknown[] = []) => ((await db.query<{ n: number }>(sql, params)).rows[0]).n;

describe("seed.mjs / cleanup.mjs", () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await freshDb();
  }, 30_000);

  it("adds the fake class, subject, topic, 10 questions with schemes, and the requested number of students", async () => {
    const result = await seedLoadTest(db, { students: 300 });
    expect(result).toMatchObject({ questions: 10, studentsAdded: 300, studentsTotal: 300 });
    expect(await count(db, "SELECT count(*)::int AS n FROM users WHERE email LIKE $1 AND role = 'student'", [`%@${LOAD_EMAIL_DOMAIN}`])).toBe(300);
    expect(await count(db, "SELECT count(*)::int AS n FROM questions")).toBe(10);
    expect(await count(db, "SELECT count(*)::int AS n FROM mark_schemes")).toBe(10);
    // 6 written, 2 short, 2 multiple choice: every kind of question is in the test
    const types = (await db.query<{ type: string; n: number }>("SELECT type, count(*)::int AS n FROM questions GROUP BY type ORDER BY type")).rows;
    expect(types).toEqual([{ type: "long", n: 6 }, { type: "mcq", n: 2 }, { type: "short", n: 2 }]);
    // every student is in the fake class (a student must have one)
    expect(await count(db, "SELECT count(*)::int AS n FROM users u JOIN classes c ON c.id = u.class_id WHERE c.name = $1", [LOAD_CLASS])).toBe(300);
  });

  it("is safe to run again (adds only what is missing) and can grow the crowd", async () => {
    await seedLoadTest(db, { students: 5 });
    expect(await seedLoadTest(db, { students: 5 })).toMatchObject({ studentsAdded: 0, studentsTotal: 5 });
    expect(await seedLoadTest(db, { students: 8 })).toMatchObject({ studentsAdded: 3, studentsTotal: 8 });
    expect(await count(db, "SELECT count(*)::int AS n FROM questions")).toBe(10); // no duplicate questions
  });

  it("the fake students can log in: the app's own password check accepts the seeded hash", async () => {
    await seedLoadTest(db, { students: 2 });
    const hash = (await db.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE email = $1", [emailFor(2)])).rows[0].password_hash;
    expect(await verifyPassword(DEFAULT_PASSWORD, hash)).toBe(true);
    expect(await verifyPassword("wrong password", hash)).toBe(false);
    expect(await verifyPassword("custom-pass", makePasswordHash("custom-pass"))).toBe(true);
    expect(emailFor(7)).toBe("loadtest-0007@loadtest.invalid");
  });

  it("cleanup removes the fake students WITH their tests and answers, the fake class and subject, and nothing real", async () => {
    // a real class, subject and student that must survive
    await db.exec(`
      INSERT INTO classes (name) VALUES ('Year 12A'); INSERT INTO subjects (name) VALUES ('Physics');
      INSERT INTO topics (subject_id, name) VALUES (1, 'Motion');
      INSERT INTO questions (topic_id, level, type, text, max_marks) VALUES (1, 'AS', 'long', 'Real question', 3);
      INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('real@school.test', 'Real Student', 'h', 'student', 1);
      INSERT INTO users (email, name, password_hash, role) VALUES ('teacher@school.test', 'Teacher', 'h', 'admin');
    `);
    const seeded = await seedLoadTest(db, { students: 4 });
    // a fake student has done a test; a login counter exists for a fake email
    await db.query("INSERT INTO attempts (user_id, subject_id, topic_id, level, status) SELECT id, $1, $2, 'AS', 'in_progress' FROM users WHERE email = $3", [seeded.subjectId, seeded.topicId, emailFor(1)]);
    const questionId = (await db.query<{ id: number }>("SELECT id FROM questions WHERE topic_id = $1 LIMIT 1", [seeded.topicId])).rows[0].id;
    await db.query("INSERT INTO answers (attempt_id, question_id, answer_text) VALUES (1, $1, 'typed')", [questionId]);
    await db.query("INSERT INTO login_attempts (key, fail_count) VALUES ($1, 2), ('login:email:real@school.test', 1)", [`login:email:${emailFor(1)}`]);

    expect(await removeLoadTest(db)).toEqual({ studentsRemoved: 4, subjectRemoved: true, classRemoved: true });

    expect(await count(db, "SELECT count(*)::int AS n FROM users WHERE email LIKE $1", [`%@${LOAD_EMAIL_DOMAIN}`])).toBe(0);
    expect(await count(db, "SELECT count(*)::int AS n FROM attempts")).toBe(0);
    expect(await count(db, "SELECT count(*)::int AS n FROM answers")).toBe(0);
    expect(await count(db, "SELECT count(*)::int AS n FROM subjects WHERE name = $1", [LOAD_SUBJECT])).toBe(0);
    expect(await count(db, "SELECT count(*)::int AS n FROM classes WHERE name = $1", [LOAD_CLASS])).toBe(0);
    // everything real is still there
    expect(await count(db, "SELECT count(*)::int AS n FROM users")).toBe(2);
    expect(await count(db, "SELECT count(*)::int AS n FROM classes")).toBe(1);
    expect(await count(db, "SELECT count(*)::int AS n FROM subjects")).toBe(1);
    expect(await count(db, "SELECT count(*)::int AS n FROM questions WHERE text = 'Real question'")).toBe(1);
    expect(await count(db, "SELECT count(*)::int AS n FROM login_attempts")).toBe(1); // the real student's counter stays
    expect(await removeLoadTest(db)).toEqual({ studentsRemoved: 0, subjectRemoved: false, classRemoved: false }); // nothing left: harmless
  });

  it("keeps the fake class if a real student is somehow in it, and the subject if a real test used it", async () => {
    const seeded = await seedLoadTest(db, { students: 1 });
    await db.query("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('real@school.test', 'Real', 'h', 'student', $1)", [seeded.classId]);
    await db.query("INSERT INTO attempts (user_id, subject_id, topic_id, level, status) SELECT id, $1, $2, 'AS', 'in_progress' FROM users WHERE email = 'real@school.test'", [seeded.subjectId, seeded.topicId]);
    expect(await removeLoadTest(db)).toEqual({ studentsRemoved: 1, subjectRemoved: false, classRemoved: false });
    expect(await count(db, "SELECT count(*)::int AS n FROM users WHERE email = 'real@school.test'")).toBe(1);
  });
});

describe("the safety check: only a throwaway database", () => {
  it("accepts a database on this computer", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(checkDatabaseIsThrowaway(`postgresql://postgres:x@${host}:5432/loadtest`, {}).ok, host).toBe(true);
    }
  });

  it("ALWAYS refuses Neon (your real database), even when told it is a throwaway", () => {
    for (const url of ["postgresql://u:p@ep-cool-123.eu-central-1.aws.neon.tech/db", "postgresql://u:p@ep-x.neon.tech/db?sslmode=require", "postgresql://u:p@something.region.neon.build/db"]) {
      const result = checkDatabaseIsThrowaway(url, { LOAD_TEST_DATABASE_IS_THROWAWAY: "yes" });
      expect(result.ok, url).toBe(false);
      expect(result.reason).toContain("Neon");
    }
  });

  it("refuses any other remote host unless it is explicitly confirmed as a throwaway", () => {
    const url = "postgresql://u:p@staging-db.example.com:5432/db";
    const refused = checkDatabaseIsThrowaway(url, {});
    expect(refused.ok).toBe(false);
    expect(refused.reason).toContain("LOAD_TEST_DATABASE_IS_THROWAWAY=yes");
    expect(checkDatabaseIsThrowaway(url, { LOAD_TEST_DATABASE_IS_THROWAWAY: "yes" }).ok).toBe(true);
    expect(checkDatabaseIsThrowaway(url, { LOAD_TEST_DATABASE_IS_THROWAWAY: "true" }).ok).toBe(false); // exactly "yes"
  });

  it("refuses a missing or broken address, and never puts the connection string in its answer", () => {
    expect(checkDatabaseIsThrowaway(undefined, {}).ok).toBe(false);
    expect(checkDatabaseIsThrowaway("not a url", {}).ok).toBe(false);
    const secretUrl = "postgresql://someone:SUPER-SECRET-PASSWORD@ep-a.neon.tech/db";
    expect(JSON.stringify(checkDatabaseIsThrowaway(secretUrl, {}))).not.toContain("SUPER-SECRET-PASSWORD");
  });

  it("the tools never read .env and never print the database address", () => {
    for (const file of ["load-test/seed.mjs", "load-test/cleanup.mjs", "load-test/lib.mjs", "scripts/db-export.mjs", "scripts/db-import.mjs", "scripts/db-copy.mjs"]) {
      const source = read(file);
      expect(source, file).not.toMatch(/dotenv|readFileSync\([^)]*\.env|\.env["']/);
      // only the host name is ever printed
      const printLines = source.split("\n").filter((l) => /console\.(log|error|warn)/.test(l));
      for (const line of printLines) expect(line, `${file}: ${line.trim()}`).not.toMatch(/\burl\b(?!\s*\?)|connectionString|process\.env\.(SOURCE|TARGET)?_?DATABASE_URL/);
    }
  });
});

// --- the k6 script has its own copy of the protocol helpers: prove it behaves like load-test/protocol.mjs ----------------

function k6Protocol() {
  const source = read("load-test/k6-load-test.js");
  const start = source.indexOf("// --- BEGIN SHARED PROTOCOL");
  const end = source.indexOf("// --- END SHARED PROTOCOL");
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const block = source.slice(start, end);
  return new Function(`${block}; return { unescapeHtml, hiddenInputs, multipartBody, parseQuestions, answerFor, scriptSources, extractActionIds };`)() as typeof protocol;
}

// Samples shaped like the real pages (the login form is what the server really sends).
const LOGIN_HTML = `<form class="form" action="" encType="multipart/form-data" method="POST"><input type="hidden" name="$ACTION_REF_1"/><input type="hidden" name="$ACTION_1:0" value="{&quot;id&quot;:&quot;603894b45507617ec746c9499b71568871d7fb596f&quot;,&quot;bound&quot;:&quot;$@1&quot;}"/><input type="hidden" name="$ACTION_1:1" value="[{}]"/><input type="hidden" name="$ACTION_KEY" value="kfd543f9f3f72230e846b1ddb044a0751"/><input type="email" name="email"/><input type="password" name="password"/></form>`;
const TEST_HTML = `<script src="/_next/static/chunks/a1.js" async=""></script><script src="/_next/static/chunks/b2.js?x=1&amp;y=2" async=""></script><script src="/_next/static/chunks/a1.js"></script>
<textarea class="answer-long" data-qid="11" rows="8"></textarea><input type="text" class="answer-short" data-qid="12" maxLength="500"/>
<input type="radio" name="q13" data-qid="13" value="0"/><input type="radio" name="q13" data-qid="13" value="1"/><textarea data-qid="14"></textarea><input type="hidden" name="other" value="1"/>`;
const CHUNK = `x=(0,n.createServerReference)("783e727f1ac24f9d8b1bb2f8e3c6a0d94c5b7a1e02",n.callServer,void 0,n.findSourceMapURL,"saveAnswerAction");y=(0,n.createServerReference)("40441327aa11bb22cc33dd44ee55ff6677889900ab",n.callServer,void 0,n.findSourceMapURL,"finishAttemptAction");z=(0,n.createServerReference)("1111111111111111111111111111111111111111",n.callServer,void 0,n.findSourceMapURL,"somethingElse")`;

describe("the k6 script's protocol copy behaves exactly like load-test/protocol.mjs", () => {
  const k6 = k6Protocol();

  it("reads the hidden fields of a form, undoing the HTML escaping", () => {
    const fields = protocol.hiddenInputs(LOGIN_HTML);
    expect(fields.map(([n]) => n)).toEqual(["$ACTION_REF_1", "$ACTION_1:0", "$ACTION_1:1", "$ACTION_KEY"]);
    expect(fields[1][1]).toBe('{"id":"603894b45507617ec746c9499b71568871d7fb596f","bound":"$@1"}');
    expect(k6.hiddenInputs(LOGIN_HTML)).toEqual(fields);
    expect(protocol.unescapeHtml("a &amp; b &quot;c&quot; &lt;d&gt; &#x27;e&#39;")).toBe(`a & b "c" <d> 'e'`);
    expect(k6.unescapeHtml("a &amp; b &quot;c&quot;")).toBe('a & b "c"');
  });

  it("finds the questions and their kinds, once each", () => {
    const expected = [{ id: 11, kind: "long" }, { id: 12, kind: "short" }, { id: 13, kind: "mcq" }, { id: 14, kind: "long" }];
    expect(protocol.parseQuestions(TEST_HTML)).toEqual(expected);
    expect(k6.parseQuestions(TEST_HTML)).toEqual(expected);
    expect(protocol.parseQuestions("<p>no questions here</p>")).toEqual([]);
  });

  it("builds the same multipart body the server accepts", () => {
    const fields: [string, string][] = [["email", "a@b.c"], ["$ACTION_1:0", '{"id":"x"}'], ["note", "line1\nline2"]];
    const body = protocol.multipartBody(fields, "BOUND");
    expect(body).toBe(
      '--BOUND\r\nContent-Disposition: form-data; name="email"\r\n\r\na@b.c\r\n' +
        '--BOUND\r\nContent-Disposition: form-data; name="$ACTION_1:0"\r\n\r\n{"id":"x"}\r\n' +
        '--BOUND\r\nContent-Disposition: form-data; name="note"\r\n\r\nline1\nline2\r\n--BOUND--\r\n',
    );
    expect(k6.multipartBody(fields, "BOUND")).toBe(body);
  });

  it("makes the same answers: written text grows, short answers are right, a choice is an option number", () => {
    for (const question of [{ id: 11, kind: "long" }, { id: 12, kind: "short" }, { id: 13, kind: "mcq" }, { id: 14, kind: "short" }] as const) {
      for (let part = 1; part <= 3; part++) expect(k6.answerFor(question, part, 3), `${question.kind} ${part}`).toBe(protocol.answerFor(question, part, 3));
    }
    const grow = [1, 2, 3].map((part) => protocol.answerFor({ id: 1, kind: "long" }, part, 3).length);
    expect(grow[0]).toBeLessThan(grow[1]);
    expect(grow[1]).toBeLessThan(grow[2]);
    expect(["8", "16"]).toContain(protocol.answerFor({ id: 2, kind: "short" }, 1, 1));
    expect(Number(protocol.answerFor({ id: 13, kind: "mcq" }, 1, 1))).toBeLessThan(4);
  });

  it("finds the script files of a page and the two action ids inside them (ignoring other actions)", () => {
    expect(protocol.scriptSources(TEST_HTML)).toEqual(["/_next/static/chunks/a1.js", "/_next/static/chunks/b2.js?x=1&y=2"]);
    expect(k6.scriptSources(TEST_HTML)).toEqual(protocol.scriptSources(TEST_HTML));
    const ids = { saveAnswerAction: "783e727f1ac24f9d8b1bb2f8e3c6a0d94c5b7a1e02", finishAttemptAction: "40441327aa11bb22cc33dd44ee55ff6677889900ab" };
    expect(protocol.extractActionIds(CHUNK)).toEqual(ids);
    expect(k6.extractActionIds(CHUNK)).toEqual(ids);
    expect(protocol.extractActionIds("nothing here")).toEqual({});
  });

  it("the real action functions the page calls still exist under the names the load test looks for", () => {
    const actions = read("app/actions/attempts.ts");
    expect(actions).toMatch(/export async function saveAnswerAction\(/);
    expect(actions).toMatch(/export async function finishAttemptAction\(/);
    expect(actions).toMatch(/export async function startTestAction\(/);
    expect(read("app/test/[attemptId]/TestForm.tsx")).toMatch(/data-qid=/);
  });
});

describe("the k6 script's rules", () => {
  const script = read("load-test/k6-load-test.js");

  it("has the pass/fail thresholds the README explains", () => {
    expect(script).toMatch(/http_req_failed: \["rate<0\.01"\]/);
    expect(script).toMatch(/http_req_duration: \["p\(95\)<1000"\]/);
    expect(script).toMatch(/checks: \["rate>0\.99"\]/);
    for (const step of ["login", "autosave", "finish", "status"]) expect(script).toContain(`step:${step}`);
  });

  it("is plain ES2015 (no syntax an older k6 would not understand)", () => {
    const withoutComments = script.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    expect(withoutComments).not.toMatch(/\?\.|\?\?|matchAll|\.flat\(|=>\s*\{[^}]*await/);
  });

  it("walks the whole journey: log in, subject, start, test, autosave, finish, results, status", () => {
    for (const piece of ['"/login"', "/dashboard", "/subjects/", "Next-Action", "autosave", "finish", "/results", "/api/attempts/"]) expect(script).toContain(piece);
  });
});
