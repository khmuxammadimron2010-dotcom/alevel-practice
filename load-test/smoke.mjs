// ONE fake student does the whole journey, once, and every step is checked and timed.
// Run this BEFORE the k6 load test: if it passes, your seed, your server and your settings are right.
// It needs no extra software (Node 18 or newer). It sends exactly the requests k6-load-test.js sends.
//
//   BASE_URL=http://127.0.0.1:3000 node load-test/smoke.mjs
//   (options: STUDENT_NUMBER=1, LOAD_TEST_PASSWORD=..., VERBOSE=1)
//
// The journey: log in -> open the subject -> Start a test -> open the test -> autosave answers while
// "typing" -> press Finish -> open the results page and poll its status.
import { DEFAULT_PASSWORD, emailFor } from "./lib.mjs";
import { answerFor, discoverActionIds, hiddenInputs, parseQuestions, unescapeHtml } from "./protocol.mjs";

const BASE = (process.env.BASE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const email = emailFor(Number(process.env.STUDENT_NUMBER ?? 1));
const password = process.env.LOAD_TEST_PASSWORD || DEFAULT_PASSWORD;

// A tiny cookie jar (fetch does not keep cookies by itself).
const jar = new Map();
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");

async function request(path, init = {}) {
  const started = performance.now();
  const res = await fetch(`${BASE}${path}`, { redirect: "manual", ...init, headers: { ...(init.headers ?? {}), cookie: cookieHeader() } });
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1));
  }
  const body = await res.text();
  return { res, body, ms: Math.round(performance.now() - started) };
}

let failures = 0;
function step(name, ok, ms, extra = "") {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${name.padEnd(34)} ${String(ms).padStart(5)} ms  ${extra}`);
}

// 1. Log in: the login form is a normal form POST with some hidden fields the server put there.
let r = await request("/login");
const form = new FormData();
for (const [name, value] of hiddenInputs(r.body)) form.set(name, value);
form.set("email", email);
form.set("password", password);
r = await request("/login", { method: "POST", body: form });
step("log in", r.res.status === 303 && jar.has("session"), r.ms, `-> ${r.res.headers.get("location")}`);
if (!jar.has("session")) {
  console.log("Login did not work. Is the seed done (node load-test/seed.mjs), and is LOAD_TEST_PASSWORD the same?");
  process.exit(1);
}

// 2. The student's home page lists the subjects.
r = await request("/dashboard");
const subjectId = /href="\/subjects\/(\d+)"/.exec(r.body)?.[1];
step("dashboard", r.res.status === 200 && !!subjectId, r.ms, subjectId ? `subject ${subjectId}` : "no subject card found");
if (!subjectId) process.exit(1);

// 3. Pick a topic: the Start button is a form with hidden fields.
r = await request(`/subjects/${subjectId}`);
const startForm = /<form[^>]*>(?:(?!<\/form>)[\s\S])*name="topic_id"[\s\S]*?<\/form>/.exec(r.body)?.[0];
step("subject page", r.res.status === 200 && !!startForm, r.ms);
if (!startForm) process.exit(1);
const start = new FormData();
for (const [name, value] of hiddenInputs(startForm)) start.set(name, value);
start.set("level", "AS");
r = await request(`/subjects/${subjectId}`, { method: "POST", body: start });
const attemptId = /\/test\/(\d+)/.exec(r.res.headers.get("location") ?? "")?.[1];
step("start test", r.res.status === 303 && !!attemptId, r.ms, attemptId ? `attempt ${attemptId}` : `status ${r.res.status}`);
if (!attemptId) process.exit(1);

// 4. Open the test page and read its questions.
r = await request(`/test/${attemptId}`);
const questions = parseQuestions(r.body);
step("open test", r.res.status === 200 && questions.length > 0, r.ms, `${questions.length} questions`);
if (questions.length === 0) process.exit(1);

// The autosave and Finish buttons call server actions. Their ids are inside the page's script files.
const ids = await discoverActionIds(BASE, r.body, (p) => request(p));
step("find action ids", !!ids.saveAnswerAction && !!ids.finishAttemptAction, 0, ids.saveAnswerAction ? "found" : "NOT FOUND (see load-test/README.md)");
if (!ids.saveAnswerAction || !ids.finishAttemptAction) process.exit(1);

/** Call a server action the way the browser does: POST to the page with a Next-Action header. */
const callAction = (id, args) =>
  request(`/test/${attemptId}`, {
    method: "POST",
    headers: { "Next-Action": id, Accept: "text/x-component", "Content-Type": "text/plain;charset=UTF-8" },
    body: JSON.stringify(args),
  });

// 5. Autosave: for every question, "type" in three bursts, then the final answer.
let seq = Date.now();
let saves = 0;
let slowest = 0;
for (const q of questions) {
  for (let part = 1; part <= 3; part++) {
    r = await callAction(ids.saveAnswerAction, [Number(attemptId), q.id, answerFor(q, part, 3), seq++]);
    saves++;
    slowest = Math.max(slowest, r.ms);
    if (!(r.res.status === 200 && r.body.includes('"ok":true'))) step(`autosave question ${q.id}`, false, r.ms, r.body.slice(0, 120));
  }
}
step(`autosave x${saves}`, failures === 0, slowest, "(time shown = slowest save)");

// 6. Finish.
r = await callAction(ids.finishAttemptAction, [Number(attemptId)]);
step("finish", r.res.status === 200 && r.body.includes('"ok":true'), r.ms, r.body.slice(0, 100).replace(/\s+/g, " "));

// 7. Results page, then a few status polls (the page asks this every few seconds while marking).
r = await request(`/test/${attemptId}/results`);
step("results page", r.res.status === 200 && /Waiting for your teacher|Marking in progress|Your score/.test(r.body), r.ms);
for (let i = 1; i <= 3; i++) {
  r = await request(`/api/attempts/${attemptId}/status`);
  step(`status poll ${i}`, r.res.status === 200 && /"status":"(queued|marking|done)"/.test(r.body), r.ms, r.body.trim());
}

console.log(failures === 0 ? "\nSMOKE TEST PASSED: the whole journey works." : `\nSMOKE TEST FAILED: ${failures} step(s) went wrong.`);
process.exit(failures === 0 ? 0 : 1);
