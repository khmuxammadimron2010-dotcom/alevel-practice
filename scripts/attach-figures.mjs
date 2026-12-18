// Attach figure pictures to TEXT questions already uploaded by CSV (topic + level + first line "Paper 4 · Question N").
// A figure is a photo / diagram / graph that cannot be typed; the site shows it ABOVE the typed question and its parts.
//
//   node --env-file=.env scripts/attach-figures.mjs "<topic folder>" --subject Biology --level A2 [--apply]
//
// Reads <folder>\topic.txt (+ suffix via --suffix " (Paper 4)"), figures.json = {"<N>": ["fig-0003-1.png", ...]} and the files in
// <folder>\figures\. Several figures of one question are stacked into ONE picture (a question has one picture slot). Dry run unless --apply.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";
import sharp from "sharp";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const folder = args.find((a, i) => !a.startsWith("--") && (i === 0 || !["--subject", "--level", "--suffix", "--source"].includes(args[i - 1])));
const subjectName = opt("--subject", "Biology");
const level = opt("--level", "A2");
const suffix = opt("--suffix", " (Paper 4)");
const source = opt("--source", "Paper 4");
if (!folder || !process.env.DATABASE_URL) { console.error("Usage: node --env-file=.env scripts/attach-figures.mjs <topic folder> [--subject] [--level] [--suffix] [--apply]"); process.exit(2); }

const topic = fs.readFileSync(path.join(folder, "topic.txt"), "utf8").trim() + suffix;
const figures = JSON.parse(fs.readFileSync(path.join(folder, "figures.json"), "utf8"));
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, ssl: process.env.DATABASE_SSL === "1" ? { rejectUnauthorized: false } : undefined });
console.log(`Target host: ${new URL(process.env.DATABASE_URL).hostname}  topic: ${topic}  mode: ${apply ? "APPLY" : "dry run"}`);

/** Stack several pictures one under the other (white background, centred) into one PNG. */
async function stack(files) {
  const imgs = [];
  for (const f of files) { const b = fs.readFileSync(path.join(folder, "figures", f)); const m = await sharp(b).metadata(); imgs.push({ b, w: m.width, h: m.height }); }
  if (imgs.length === 1) return imgs[0].b;
  const width = Math.max(...imgs.map((i) => i.w)); const gap = 16;
  const height = imgs.reduce((s, i) => s + i.h, 0) + gap * (imgs.length - 1);
  let y = 0; const layers = [];
  for (const i of imgs) { layers.push({ input: i.b, left: Math.floor((width - i.w) / 2), top: y }); y += i.h + gap; }
  return sharp({ create: { width, height, channels: 3, background: "#ffffff" } }).composite(layers).png().toBuffer();
}

const client = await pool.connect();
let done = 0, missing = 0;
try {
  await client.query("BEGIN");
  for (const [n, files] of Object.entries(figures)) {
    const png = await stack(files);
    if (png.length > 1_500_000) { console.log(`question ${n}: picture too big, skipped`); missing++; continue; }
    const row = (await client.query(
      `SELECT q.id FROM questions q JOIN topics t ON t.id = q.topic_id JOIN subjects s ON s.id = t.subject_id
        WHERE lower(s.name) = lower($1) AND t.name = $2 AND q.level = $3 AND q.type <> 'pic_mcq'
          AND split_part(q.text, E'\\n', 1) = $4 AND q.image_url IS NULL`,
      [subjectName, topic, level, `${source} · Question ${n}`],
    )).rows;
    if (row.length !== 1) { console.log(`question ${n}: ${row.length === 0 ? "no text question found (upload the CSV first)" : "more than one match"}; skipped`); missing++; continue; }
    const version = crypto.createHash("sha256").update(png).digest("hex").slice(0, 12);
    await client.query(
      `INSERT INTO question_images (question_id, content_type, data, version) VALUES ($1, 'image/png', $2, $3)
       ON CONFLICT (question_id) DO UPDATE SET data = EXCLUDED.data, version = EXCLUDED.version`, [row[0].id, png, version]);
    await client.query(`UPDATE questions SET image_url = '/api/question-images/' || id || '?v=' || $2 WHERE id = $1`, [row[0].id, version]);
    done++;
  }
  await client.query(apply ? "COMMIT" : "ROLLBACK");
} catch (e) { await client.query("ROLLBACK").catch(() => {}); console.error("FAILED, nothing saved:", e.message); process.exit(1); } finally { client.release(); await pool.end(); }
console.log(`${apply ? "attached" : "would attach"} ${done} figure(s); ${missing} skipped.`);
