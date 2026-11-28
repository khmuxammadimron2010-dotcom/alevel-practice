// How a "browser" talks to this app, written once and used by smoke.mjs.
// (k6-load-test.js repeats the same few functions: k6 cannot import Node files.)
// tests/load-test-tools.test.ts checks that both copies behave the same.

/** Undo the HTML escaping React puts in attribute values (&quot; &amp; ...). */
export function unescapeHtml(text) {
  return text.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/**
 * Every hidden field of a form: [[name, value], ...]. A server-action form carries hidden fields
 * ($ACTION_ID..., $ACTION_REF..., $ACTION_KEY) that must be sent back with it.
 */
export function hiddenInputs(html) {
  const found = [];
  for (const tag of html.match(/<input\b[^>]*>/g) ?? []) {
    if (!/type="hidden"/.test(tag)) continue;
    const name = /\bname="([^"]*)"/.exec(tag)?.[1];
    if (name === undefined) continue;
    const value = /\bvalue="([^"]*)"/.exec(tag)?.[1] ?? "";
    found.push([unescapeHtml(name), unescapeHtml(value)]);
  }
  return found;
}

/**
 * A multipart/form-data body written by hand: [[name, value], ...] -> text. k6 has no FormData, and the
 * server does NOT accept the simpler url-encoded form for these forms, so k6 sends this instead.
 * Send it with the header  Content-Type: multipart/form-data; boundary=<the same boundary>.
 */
export function multipartBody(fields, boundary) {
  let out = "";
  for (const [name, value] of fields) out += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  return `${out}--${boundary}--\r\n`;
}

/**
 * The questions of the test page: [{ id, kind }], kind = "long" | "short" | "mcq".
 * Written answers have data-qid on a textarea (long) or a text box (short); multiple choice has
 * radio buttons named q<ID>.
 */
export function parseQuestions(html) {
  const byId = new Map();
  for (const tag of html.match(/<(?:textarea|input)\b[^>]*>/g) ?? []) {
    const id = /\bdata-qid="(\d+)"/.exec(tag)?.[1];
    if (!id) continue;
    const kind = tag.startsWith("<textarea") ? "long" : /type="radio"/.test(tag) ? "mcq" : "short";
    if (!byId.has(id)) byId.set(id, kind);
  }
  return [...byId].map(([id, kind]) => ({ id: Number(id), kind }));
}

/**
 * What a student "has typed so far" after part `part` of `parts`.
 * Written answers grow, a short answer is 8 or 16 (both right for the fake questions), and a multiple
 * choice answer is the number of an option ("2" = the third one).
 */
export function answerFor(question, part, parts) {
  if (question.kind === "mcq") return String(question.id % 4);
  if (question.kind === "short") return question.id % 2 === 0 ? "8" : "16";
  const sentence =
    "Computers use binary because transistors have two states, on and off, which map to one and zero, and that makes the circuits simple and reliable. ";
  return sentence.repeat(Math.max(1, Math.round((part / parts) * 3))).trim();
}

/**
 * Server actions are called by an id the build gives them. The ids are written inside the page's
 * script files as createServerReference("<id>", ..., "<functionName>"), so read them from there.
 * `get(path)` must return { body }. Returns { saveAnswerAction, finishAttemptAction } (undefined if not found).
 */
export async function discoverActionIds(base, pageHtml, get) {
  const found = {};
  for (const src of scriptSources(pageHtml)) {
    const path = src.startsWith(base) ? src.slice(base.length) : src;
    if (!path.startsWith("/")) continue;
    const { body } = await get(path);
    Object.assign(found, extractActionIds(body));
    if (found.saveAnswerAction && found.finishAttemptAction) break;
  }
  return found;
}

/** The address of every script file a page loads, without repeats. */
export function scriptSources(html) {
  const out = [];
  const pattern = /<script[^>]*\bsrc="([^"]+)"/g;
  let m;
  while ((m = pattern.exec(html)) !== null) {
    const src = unescapeHtml(m[1]);
    if (out.indexOf(src) === -1) out.push(src);
  }
  return out;
}

/** The ids of the two actions the test page calls, if this script file mentions them. */
export function extractActionIds(scriptText) {
  const found = {};
  const pattern = /createServerReference\)?\(\s*"([0-9a-f]{20,})"[^)]*?"(\w+)"\s*\)/g;
  let m;
  while ((m = pattern.exec(scriptText)) !== null) {
    if (m[2] === "saveAnswerAction" || m[2] === "finishAttemptAction") found[m[2]] = m[1];
  }
  return found;
}
