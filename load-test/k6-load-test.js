// k6 load test: a whole class of students using the site at the same time.
// Read load-test/README.md first. Short version:
//
//   1. a THROWAWAY database + the app started with RUN_WORKER=0 (so no AI is ever called)
//   2. node load-test/seed.mjs            (adds 300 fake students)
//   3. node load-test/smoke.mjs           (one student; must pass first)
//   4. k6 run -e BASE_URL=http://127.0.0.1:3000 load-test/k6-load-test.js
//
// Every virtual user is one student doing the real journey: log in -> open a subject -> Start ->
// open the test -> autosave while typing -> Finish -> open the results page and poll its status.
//
// Settings (k6 -e NAME=value):
//   BASE_URL              the site to test (default http://127.0.0.1:3000)
//   STUDENTS              how many students at once (default 300; needs that many seeded)
//   LOAD_TEST_PASSWORD    the fake students' password (default: the one seed.mjs prints)
//   RAMP_SECONDS          logins are spread randomly over this many seconds (default 60; 0 = everybody at once)
//   SAVE_PAUSE_SECONDS    pause between autosaves (default 2; the real page saves at most every ~1 s)
//   SAVES_PER_QUESTION    autosaves while typing one question (default 3)
//   POLLS, POLL_PAUSE_SECONDS   status checks on the results page (default 4, every 4 s)
//   ITERATIONS            journeys per student (default 1)
//   SAVE_ACTION_ID, FINISH_ACTION_ID   only if automatic discovery fails (see README)
//
// Written in plain ES2015 so every k6 version can run it. The block between the SHARED PROTOCOL markers
// is a copy of load-test/protocol.mjs; tests/load-test-tools.test.ts checks the two behave the same.
import http from "k6/http";
import exec from "k6/execution";
import { check, sleep } from "k6";
import { Counter } from "k6/metrics";

var BASE_URL = (__ENV.BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
var STUDENTS = Number(__ENV.STUDENTS || 300);
var PASSWORD = __ENV.LOAD_TEST_PASSWORD || "LoadTest-Password-1";
var RAMP_SECONDS = Number(__ENV.RAMP_SECONDS === undefined ? 60 : __ENV.RAMP_SECONDS);
var SAVE_PAUSE = Number(__ENV.SAVE_PAUSE_SECONDS === undefined ? 2 : __ENV.SAVE_PAUSE_SECONDS);
var SAVES_PER_QUESTION = Math.max(1, Number(__ENV.SAVES_PER_QUESTION || 3));
var POLLS = Number(__ENV.POLLS === undefined ? 4 : __ENV.POLLS);
var POLL_PAUSE = Number(__ENV.POLL_PAUSE_SECONDS === undefined ? 4 : __ENV.POLL_PAUSE_SECONDS);

// --- the pass / fail rules -------------------------------------------------------------------------
// "Fast enough" for a classroom: nobody should wait more than a second for a normal page, and almost
// every request must work. Login is allowed longer because checking a password is deliberately slow.
export var options = {
  scenarios: {
    students: {
      executor: "per-vu-iterations",
      vus: STUDENTS,
      iterations: Number(__ENV.ITERATIONS || 1),
      maxDuration: __ENV.MAX_DURATION || "30m",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"], // fewer than 1% of requests may fail
    http_req_duration: ["p(95)<1000"], // 95% of all requests under 1 second
    checks: ["rate>0.99"], // 99% of the "did it really work" checks must pass
    "http_req_duration{step:login}": ["p(95)<3000"],
    "http_req_duration{step:page}": ["p(95)<1000"],
    "http_req_duration{step:start}": ["p(95)<1500"],
    "http_req_duration{step:autosave}": ["p(95)<500"],
    "http_req_duration{step:finish}": ["p(95)<1500"],
    "http_req_duration{step:status}": ["p(95)<500"],
    journeys_completed: ["count>=" + Math.floor(STUDENTS * Number(__ENV.ITERATIONS || 1) * 0.99)],
  },
};

var journeysCompleted = new Counter("journeys_completed");

// --- BEGIN SHARED PROTOCOL (copy of load-test/protocol.mjs) -------------------------------------------
function unescapeHtml(text) {
  return text.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function hiddenInputs(html) {
  var found = [];
  var tags = html.match(/<input\b[^>]*>/g) || [];
  for (var i = 0; i < tags.length; i++) {
    var tag = tags[i];
    if (!/type="hidden"/.test(tag)) continue;
    var name = /\bname="([^"]*)"/.exec(tag);
    if (!name) continue;
    var value = /\bvalue="([^"]*)"/.exec(tag);
    found.push([unescapeHtml(name[1]), unescapeHtml(value ? value[1] : "")]);
  }
  return found;
}

function multipartBody(fields, boundary) {
  var out = "";
  for (var i = 0; i < fields.length; i++) {
    out += "--" + boundary + '\r\nContent-Disposition: form-data; name="' + fields[i][0] + '"\r\n\r\n' + fields[i][1] + "\r\n";
  }
  return out + "--" + boundary + "--\r\n";
}

function parseQuestions(html) {
  var order = [];
  var kinds = {};
  var tags = html.match(/<(?:textarea|input)\b[^>]*>/g) || [];
  for (var i = 0; i < tags.length; i++) {
    var tag = tags[i];
    var id = /\bdata-qid="(\d+)"/.exec(tag);
    if (!id) continue;
    var kind = tag.indexOf("<textarea") === 0 ? "long" : /type="radio"/.test(tag) ? "mcq" : "short";
    if (kinds[id[1]] === undefined) {
      kinds[id[1]] = kind;
      order.push(id[1]);
    }
  }
  return order.map(function (id) {
    return { id: Number(id), kind: kinds[id] };
  });
}

function answerFor(question, part, parts) {
  if (question.kind === "mcq") return String(question.id % 4);
  if (question.kind === "short") return question.id % 2 === 0 ? "8" : "16";
  var sentence =
    "Computers use binary because transistors have two states, on and off, which map to one and zero, and that makes the circuits simple and reliable. ";
  var times = Math.max(1, Math.round((part / parts) * 3));
  var text = "";
  for (var i = 0; i < times; i++) text += sentence;
  return text.trim();
}

function scriptSources(html) {
  var out = [];
  var pattern = /<script[^>]*\bsrc="([^"]+)"/g;
  var m;
  while ((m = pattern.exec(html)) !== null) {
    var src = unescapeHtml(m[1]);
    if (out.indexOf(src) === -1) out.push(src);
  }
  return out;
}

function extractActionIds(scriptText) {
  var found = {};
  var pattern = /createServerReference\)?\(\s*"([0-9a-f]{20,})"[^)]*?"(\w+)"\s*\)/g;
  var m;
  while ((m = pattern.exec(scriptText)) !== null) {
    if (m[2] === "saveAnswerAction" || m[2] === "finishAttemptAction") found[m[2]] = m[1];
  }
  return found;
}
// --- END SHARED PROTOCOL -----------------------------------------------------------------------------------

function emailFor(n) {
  var s = String(n);
  while (s.length < 4) s = "0" + s;
  return "loadtest-" + s + "@loadtest.invalid";
}

/** POST a form the way a browser does (multipart, with the form's own hidden fields). */
function postForm(path, fields, tags) {
  var boundary = "----k6form" + Math.random().toString(16).slice(2);
  return http.post(BASE_URL + path, multipartBody(fields, boundary), {
    headers: { "Content-Type": "multipart/form-data; boundary=" + boundary },
    redirects: 0, // we read the Location header ourselves
    tags: tags,
  });
}

/** Log in as student n. Returns the response of the login POST (a 303 with the session cookie). */
function login(n) {
  var page = http.get(BASE_URL + "/login", { tags: { step: "page", name: "GET /login" } });
  var fields = hiddenInputs(page.body);
  fields.push(["email", emailFor(n)]);
  fields.push(["password", PASSWORD]);
  return postForm("/login", fields, { step: "login", name: "POST /login" });
}

/** Start (or resume) the fake test. Returns { attemptId } or null. */
function startTest() {
  var home = http.get(BASE_URL + "/dashboard", { tags: { step: "page", name: "GET /dashboard" } });
  var subject = /href="\/subjects\/(\d+)"/.exec(home.body);
  if (!check(home, { "dashboard shows a subject": function (r) { return r.status === 200 && !!subject; } })) return null;

  var subjectPage = http.get(BASE_URL + "/subjects/" + subject[1], { tags: { step: "page", name: "GET /subjects/:id" } });
  var form = /<form[^>]*>(?:(?!<\/form>)[\s\S])*name="topic_id"[\s\S]*?<\/form>/.exec(subjectPage.body);
  if (!check(subjectPage, { "subject page has a Start form": function (r) { return r.status === 200 && !!form; } })) return null;

  var fields = hiddenInputs(form[0]);
  fields.push(["level", "AS"]);
  var started = postForm("/subjects/" + subject[1], fields, { step: "start", name: "POST /subjects/:id (start)" });
  var location = started.headers.Location || started.headers.location || "";
  var attempt = /\/test\/(\d+)/.exec(location);
  if (!check(started, { "start redirects to the test": function (r) { return r.status === 303 && !!attempt; } })) return null;
  return { attemptId: Number(attempt[1]) };
}

/** Call a server action the way the browser does: POST to the page with a Next-Action header. */
function callAction(attemptId, actionId, args, step) {
  return http.post(BASE_URL + "/test/" + attemptId, JSON.stringify(args), {
    headers: { "Next-Action": actionId, Accept: "text/x-component", "Content-Type": "text/plain;charset=UTF-8" },
    tags: { step: step, name: "POST /test/:id (" + step + ")" },
  });
}

// --- setup: runs ONCE before the students arrive -----------------------------------------------------------
// Finds the ids of the autosave and Finish actions (they change with every build of the site).
export function setup() {
  if (__ENV.SAVE_ACTION_ID && __ENV.FINISH_ACTION_ID) {
    return { saveId: __ENV.SAVE_ACTION_ID, finishId: __ENV.FINISH_ACTION_ID };
  }
  var res = login(1);
  if (res.status !== 303) throw new Error("setup: could not log in as student 1 (status " + res.status + "). Did you run seed.mjs? Is LOAD_TEST_PASSWORD right?");
  var started = startTest();
  if (!started) throw new Error("setup: could not start the fake test.");
  var testPage = http.get(BASE_URL + "/test/" + started.attemptId, { tags: { step: "page", name: "GET /test/:id" } });
  var ids = {};
  var sources = scriptSources(testPage.body);
  for (var i = 0; i < sources.length; i++) {
    var src = sources[i];
    if (src.indexOf(BASE_URL) === 0) src = src.slice(BASE_URL.length);
    if (src.charAt(0) !== "/") continue;
    var found = extractActionIds(http.get(BASE_URL + src, { tags: { step: "page", name: "GET script" } }).body);
    if (found.saveAnswerAction) ids.saveAnswerAction = found.saveAnswerAction;
    if (found.finishAttemptAction) ids.finishAttemptAction = found.finishAttemptAction;
    if (ids.saveAnswerAction && ids.finishAttemptAction) break;
  }
  if (!ids.saveAnswerAction || !ids.finishAttemptAction) {
    throw new Error("setup: could not find the autosave / Finish action ids in the page scripts. See load-test/README.md (SAVE_ACTION_ID, FINISH_ACTION_ID).");
  }
  return { saveId: ids.saveAnswerAction, finishId: ids.finishAttemptAction };
}

// --- one student ---------------------------------------------------------------------------------------------------------
export default function (ids) {
  var n = ((exec.vu.idInTest - 1) % STUDENTS) + 1; // virtual user 1 = fake student 1, and so on

  // Students do not all arrive in the same millisecond.
  if (RAMP_SECONDS > 0) sleep(Math.random() * RAMP_SECONDS);

  // 1. Log in.
  var loggedIn = login(n);
  if (!check(loggedIn, { "login works": function (r) { return r.status === 303; } })) return;

  // 2. Pick the topic and press Start.
  var started = startTest();
  if (!started) return;

  // 3. Open the test.
  var testPage = http.get(BASE_URL + "/test/" + started.attemptId, { tags: { step: "page", name: "GET /test/:id" } });
  var questions = parseQuestions(testPage.body);
  if (!check(testPage, { "test page shows questions": function (r) { return r.status === 200 && questions.length > 0; } })) return;

  // 4. Answer: "type" each question in a few bursts, autosaving as the real page does.
  var seq = Date.now();
  for (var q = 0; q < questions.length; q++) {
    var times = questions[q].kind === "long" ? SAVES_PER_QUESTION : 1;
    for (var part = 1; part <= times; part++) {
      var saved = callAction(started.attemptId, ids.saveId, [started.attemptId, questions[q].id, answerFor(questions[q], part, times), seq++], "autosave");
      check(saved, { "autosave works": function (r) { return r.status === 200 && r.body.indexOf('"ok":true') !== -1; } });
      sleep(SAVE_PAUSE);
    }
  }

  // 5. Finish.
  var finished = callAction(started.attemptId, ids.finishId, [started.attemptId], "finish");
  if (!check(finished, { "finish works": function (r) { return r.status === 200 && r.body.indexOf('"ok":true') !== -1; } })) return;

  // 6. The results page, then a few status checks (the page asks every few seconds while marking runs).
  var results = http.get(BASE_URL + "/test/" + started.attemptId + "/results", { tags: { step: "page", name: "GET /test/:id/results" } });
  check(results, { "results page opens": function (r) { return r.status === 200; } });
  for (var p = 0; p < POLLS; p++) {
    sleep(POLL_PAUSE);
    var status = http.get(BASE_URL + "/api/attempts/" + started.attemptId + "/status", { tags: { step: "status", name: "GET /api/attempts/:id/status" } });
    check(status, { "status check works": function (r) { return r.status === 200 && /"status":"(queued|marking|done)"/.test(r.body); } });
  }
  journeysCompleted.add(1);
}
