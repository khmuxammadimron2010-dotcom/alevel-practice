// One-off helper: import picture multiple-choice packs (made by scripts/make_picture_mcq_pack.py) straight into the database that
// DATABASE_URL points at, doing exactly what the admin page "Import picture multiple choice" does (same SQL, same checks).
//
//   node --env-file=.env scripts/import-picture-mcq-packs.mjs "C:\Users\<you>\bio-packs\upload" [--subject Biology] [--apply]
//
// WITHOUT --apply it is a DRY RUN: every pack is checked and imported inside a transaction that is then rolled back (nothing saved).
// WITH --apply each pack is saved as ONE all-or-nothing transaction. Re-running is safe: the same question is updated, not duplicated.
// Never prints the database address, a password or any answer letter. The new questions are owned by the Hakimov (ADMIN_EMAIL).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";
import sharp from "sharp";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const subjectIndex = args.indexOf("--subject");
const subjectName = subjectIndex >= 0 ? args[subjectIndex + 1] : "Biology";
const folder = args.find((a, i) => !a.startsWith("--") && (subjectIndex < 0 || i !== subjectIndex + 1));
if (!folder || !fs.existsSync(folder)) {
  console.error("Give the folder with the .pack.json files as the first argument.");
  process.exit(2);
}
if (!process.env.DATABASE_URL || !process.env.ADMIN_EMAIL) {
  console.error("DATABASE_URL and ADMIN_EMAIL must be set (run with: node --env-file=.env ...).");
  process.exit(2);
}

const LETTERS = "ABCD";
const MAX_PICTURE_BYTES = 700_000;

function sniff(b) {
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  return null;
}

/** Same checks as lib/admin/picture-mcq-pack.ts (the admin page). Returns { questions, errors }. */
async function readPack(file) {
  const errors = [];
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return { questions: [], errors: ["not valid JSON"] };
  }
  if (data?.format !== "picture-mcq-pack" || data?.version !== 1 || !Array.isArray(data.questions) || data.questions.length === 0) {
    return { questions: [], errors: ["not a picture-mcq-pack (version 1) with questions"] };
  }
  const seen = new Set();
  const questions = [];
  for (const [i, q] of data.questions.entries()) {
    const where = `question ${i + 1}`;
    const clean = (v, max) => (typeof v === "string" && v.trim() !== "" && v.trim().length <= max && !/[\u0000-\u001f\u007f]/.test(v.trim()) ? v.trim() : null);
    const topic = clean(q?.topic, 100);
    const text = clean(q?.source_label, 200);
    if (!topic || !text) { errors.push(`${where}: bad topic or label`); continue; }
    if (q.level !== "AS" && q.level !== "A2") { errors.push(`${where}: bad level`); continue; }
    if (typeof q.answer !== "string" || q.answer.length !== 1 || !LETTERS.includes(q.answer)) { errors.push(`${where}: bad letter`); continue; }
    if (typeof q.image_base64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(q.image_base64) || q.image_base64.length % 4 !== 0) { errors.push(`${where}: bad picture data`); continue; }
    const image = Buffer.from(q.image_base64, "base64");
    const type = sniff(image);
    if (!type || image.length < 500 || image.length > MAX_PICTURE_BYTES) { errors.push(`${where}: picture is not a WebP/JPEG/PNG of a sane size`); continue; }
    try {
      const { width = 0, height = 0 } = await sharp(image).metadata();
      if (width < 200 || width > 2500 || height < 20 || height > 5000) throw new Error("size");
      await sharp(image).raw().toBuffer();
    } catch {
      errors.push(`${where}: picture cannot be read`);
      continue;
    }
    const key = `${topic.toLowerCase()}\u0000${q.level}\u0000${text.toLowerCase()}`;
    if (seen.has(key)) { errors.push(`${where}: duplicate in the pack`); continue; }
    seen.add(key);
    questions.push({ topic, level: q.level, text, correctOption: LETTERS.indexOf(q.answer), image, type, version: crypto.createHash("sha256").update(image).digest("hex").slice(0, 12) });
  }
  return { questions, errors };
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2, ssl: process.env.DATABASE_SSL === "1" ? { rejectUnauthorized: false } : undefined });
console.log(`Target database host: ${new URL(process.env.DATABASE_URL).hostname}   mode: ${apply ? "APPLY (saves)" : "dry run (rolls back)"}   subject: ${subjectName}`);

const files = fs.readdirSync(folder).filter((f) => f.endsWith(".pack.json")).sort((a, b) => parseInt(a) - parseInt(b));
let totalNew = 0;
let totalUpdated = 0;
let failed = 0;

for (const f of files) {
  const { questions, errors } = await readPack(path.join(folder, f));
  if (errors.length > 0) {
    failed++;
    console.log(`SKIPPED ${f}: ${errors.length} problem(s), first: ${errors[0]}`);
    continue;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const admin = await client.query("SELECT id FROM users WHERE role = 'admin' AND lower(email) = lower($1)", [process.env.ADMIN_EMAIL]);
    if (!admin.rows[0]) throw new Error("the admin account was not found");
    let subject = (await client.query("SELECT id FROM subjects WHERE lower(name) = lower($1) ORDER BY id LIMIT 1", [subjectName])).rows[0];
    if (!subject) subject = (await client.query("INSERT INTO subjects (name) VALUES ($1) RETURNING id", [subjectName])).rows[0];
    const topicIds = new Map();
    let created = 0;
    let updated = 0;
    const ids = [];
    for (const q of questions) {
      const k = q.topic.toLowerCase();
      if (!topicIds.has(k)) {
        let t = (await client.query("SELECT id FROM topics WHERE subject_id = $1 AND lower(name) = lower($2) ORDER BY id LIMIT 1", [subject.id, q.topic])).rows[0];
        if (!t) t = (await client.query("INSERT INTO topics (subject_id, name) VALUES ($1, $2) RETURNING id", [subject.id, q.topic])).rows[0];
        topicIds.set(k, t.id);
      }
      const saved = await client.query(
        `WITH q AS (
           INSERT INTO questions (topic_id, level, type, text, options, max_marks, owner_id)
           VALUES ($1, $2, 'pic_mcq', $3, '["A","B","C","D"]'::jsonb, 1, $8)
           ON CONFLICT (topic_id, level, text_hash) DO UPDATE SET text = EXCLUDED.text, updated_at = now()
            WHERE questions.type = 'pic_mcq'
           RETURNING id, (xmax = 0) AS inserted
         ), img AS (
           INSERT INTO question_images (question_id, content_type, data, version)
           SELECT id, $4::text, $5::bytea, $6::text FROM q
           ON CONFLICT (question_id) DO UPDATE SET content_type = EXCLUDED.content_type, data = EXCLUDED.data, version = EXCLUDED.version
         ), scheme AS (
           INSERT INTO mark_schemes (question_id, correct_option)
           SELECT id, $7::int FROM q
           ON CONFLICT (question_id) DO UPDATE SET correct_option = EXCLUDED.correct_option
         )
         SELECT id, inserted FROM q`,
        [topicIds.get(k), q.level, q.text, q.type, q.image, q.version, q.correctOption, admin.rows[0].id],
      );
      if (!saved.rows[0]) throw new Error(`a different kind of question already has the wording "${q.text}"`);
      ids.push(saved.rows[0].id);
      if (saved.rows[0].inserted) created++;
      else updated++;
    }
    await client.query(
      `UPDATE questions q SET image_url = '/api/question-images/' || q.id || '?v=' || qi.version
         FROM question_images qi WHERE qi.question_id = q.id AND q.id = ANY($1::int[])`,
      [ids],
    );
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    totalNew += created;
    totalUpdated += updated;
    console.log(`${apply ? "SAVED  " : "checked"} ${f}: ${questions.length} questions (${created} new, ${updated} updated)`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    failed++;
    console.log(`FAILED  ${f}: ${err.message} (nothing saved for this pack)`);
  } finally {
    client.release();
  }
}
await pool.end();
console.log(`\nTotal: ${totalNew} new, ${totalUpdated} updated, ${failed} pack(s) with problems. ${apply ? "" : "(Dry run: nothing was saved.)"}`);
process.exit(failed > 0 ? 1 : 0);
