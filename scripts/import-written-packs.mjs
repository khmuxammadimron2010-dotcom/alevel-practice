// One-off helper: import "topical packs" (question picture + official mark scheme picture + parts) made by
// scripts/make_written_pack.py into the database DATABASE_URL points at. It does exactly what the admin page
// "Import a topical pack (pictures)" does (same SQL, same checks, same question text), for every *.pack.json under a folder.
//
//   node --env-file=.env scripts/import-written-packs.mjs "C:\Users\<you>\bio-p2" [--subject Biology] [--level AS] [--apply]
//
// WITHOUT --apply: a dry run (each pack is imported inside a transaction that is rolled back). WITH --apply each pack is saved
// as ONE all-or-nothing transaction. Re-running updates the same questions (never duplicates). Never prints the database address
// (only its host name), a password or a mark scheme.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const subjectName = opt("--subject", "Biology");
const level = opt("--level", "AS");
const folder = args.find((a, i) => !a.startsWith("--") && (i === 0 || !["--subject", "--level"].includes(args[i - 1])));
if (!folder || !fs.existsSync(folder) || !["AS", "A2"].includes(level)) {
  console.error("Usage: node --env-file=.env scripts/import-written-packs.mjs <folder with the topic folders> [--subject Biology] [--level AS|A2] [--apply]");
  process.exit(2);
}
if (!process.env.DATABASE_URL || !process.env.ADMIN_EMAIL) {
  console.error("DATABASE_URL and ADMIN_EMAIL must be set (run with node --env-file=.env).");
  process.exit(2);
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_IMAGE_BYTES = 1_500_000;

/** Same text as lib/admin/topical-pack.ts questionText(): what students read above the picture. */
function questionText(src, parts) {
  if (!parts.every((p) => /[A-Za-z0-9]/.test(p.l))) {
    return `${src}\nAnswer the question [${parts.reduce((s, p) => s + p.m, 0)}]`;
  }
  return `${src}\nAnswer each part and start each answer with its label: ${parts.map((p) => `${p.l} [${p.m}]`).join(", ")}`;
}

function readPack(file) {
  const errors = [];
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  const out = [];
  const seen = new Set();
  for (const ch of data.chapters ?? []) {
    for (const sub of ch.subs ?? []) {
      const topic = `${String(sub.code).trim()} ${String(sub.name).trim()}`;
      if (topic.length > 100) errors.push(`${topic}: name too long`);
      for (const q of sub.qs ?? []) {
        const where = `${topic} > ${q.id}`;
        const src = typeof q.src === "string" ? q.src.trim() : "";
        const parts = (q.parts ?? []).map((p) => ({ l: String(p.l ?? "").trim(), m: Number(p.m) }));
        if (!src || parts.length === 0 || parts.some((p) => !p.l || !Number.isInteger(p.m) || p.m < 1)) { errors.push(`${where}: source or parts are not valid`); continue; }
        const maxMarks = parts.reduce((s, p) => s + p.m, 0);
        if (maxMarks > 100) { errors.push(`${where}: more than 100 marks`); continue; }
        const image = Buffer.from(q.q?.[0] ?? "", "base64");
        const scheme = Buffer.from(q.ms?.[0] ?? "", "base64");
        if (image.length < 100 || !image.subarray(0, 8).equals(PNG) || image.length > MAX_IMAGE_BYTES) { errors.push(`${where}: bad question picture`); continue; }
        if (scheme.length < 100 || !scheme.subarray(0, 8).equals(PNG) || scheme.length > MAX_IMAGE_BYTES) { errors.push(`${where}: bad mark scheme picture`); continue; }
        const text = questionText(src, parts);
        const key = `${topic.toLowerCase()}\u0000${text.toLowerCase()}`;
        if (seen.has(key)) { errors.push(`${where}: same question twice`); continue; }
        seen.add(key);
        out.push({ topic, text, maxMarks, image, scheme, version: crypto.createHash("sha256").update(image).digest("hex").slice(0, 12) });
      }
    }
  }
  return { questions: out, errors };
}

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith(".pack.json")) files.push(p);
  }
})(folder);
files.sort();

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2, ssl: process.env.DATABASE_SSL === "1" ? { rejectUnauthorized: false } : undefined });
console.log(`Target database host: ${new URL(process.env.DATABASE_URL).hostname}   mode: ${apply ? "APPLY (saves)" : "dry run (rolls back)"}   subject: ${subjectName}   level: ${level}`);
let totalNew = 0, totalUpdated = 0, failed = 0;

for (const f of files) {
  let pack;
  try { pack = readPack(f); } catch (e) { failed++; console.log(`SKIPPED ${path.basename(f)}: not readable (${e.message})`); continue; }
  if (pack.errors.length > 0) { failed++; console.log(`SKIPPED ${path.basename(f)}: ${pack.errors.length} problem(s), first: ${pack.errors[0]}`); continue; }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const admin = (await client.query("SELECT id FROM users WHERE role = 'admin' AND lower(email) = lower($1)", [process.env.ADMIN_EMAIL])).rows[0];
    if (!admin) throw new Error("the admin account was not found");
    let subject = (await client.query("SELECT id FROM subjects WHERE lower(name) = lower($1) ORDER BY id LIMIT 1", [subjectName])).rows[0];
    if (!subject) subject = (await client.query("INSERT INTO subjects (name) VALUES ($1) RETURNING id", [subjectName])).rows[0];
    const topicIds = new Map();
    const ids = [];
    let created = 0, updated = 0;
    for (const q of pack.questions) {
      const k = q.topic.toLowerCase();
      if (!topicIds.has(k)) {
        let t = (await client.query("SELECT id FROM topics WHERE subject_id = $1 AND lower(name) = lower($2) ORDER BY id LIMIT 1", [subject.id, q.topic])).rows[0];
        if (!t) t = (await client.query("INSERT INTO topics (subject_id, name) VALUES ($1, $2) RETURNING id", [subject.id, q.topic])).rows[0];
        topicIds.set(k, t.id);
      }
      const saved = await client.query(
        `WITH q AS (
           INSERT INTO questions (topic_id, level, type, text, max_marks, owner_id)
           VALUES ($1, $2, 'long', $3, $4, $8)
           ON CONFLICT (topic_id, level, text_hash) DO UPDATE
              SET type = 'long', text = EXCLUDED.text, options = NULL, max_marks = EXCLUDED.max_marks, updated_at = now()
           RETURNING id, (xmax = 0) AS inserted
         ), img AS (
           INSERT INTO question_images (question_id, data, version)
           SELECT id, $5::bytea, $6::text FROM q
           ON CONFLICT (question_id) DO UPDATE SET data = EXCLUDED.data, version = EXCLUDED.version
         ), scheme AS (
           INSERT INTO mark_schemes (question_id, image, image_type)
           SELECT id, $7::bytea, 'image/png' FROM q
           ON CONFLICT (question_id) DO UPDATE SET image = EXCLUDED.image, image_type = EXCLUDED.image_type
         )
         SELECT id, inserted FROM q`,
        [topicIds.get(k), level, q.text, q.maxMarks, q.image, q.version, q.scheme, admin.id],
      );
      ids.push(saved.rows[0].id);
      if (saved.rows[0].inserted) created++; else updated++;
    }
    await client.query(
      `UPDATE questions q SET image_url = '/api/question-images/' || q.id || '?v=' || qi.version
         FROM question_images qi WHERE qi.question_id = q.id AND q.id = ANY($1::int[])`,
      [ids],
    );
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    totalNew += created; totalUpdated += updated;
    console.log(`${apply ? "SAVED  " : "checked"} ${path.basename(f)}: ${pack.questions.length} questions (${created} new, ${updated} updated)`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    failed++;
    console.log(`FAILED  ${path.basename(f)}: ${err.message} (nothing saved for this pack)`);
  } finally {
    client.release();
  }
}
await pool.end();
console.log(`\nTotal: ${totalNew} new, ${totalUpdated} updated, ${failed} pack(s) with problems. ${apply ? "" : "(Dry run: nothing was saved.)"}`);
process.exit(failed > 0 ? 1 : 0);
