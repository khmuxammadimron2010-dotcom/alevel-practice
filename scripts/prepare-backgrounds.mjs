// Makes the web copies of the school photo used by the "School photo" background (/admin/personalize).
//
//   node scripts/prepare-backgrounds.mjs
//
// Reads   design/backgrounds/dombit-school.jpg               (the original photo; keep it as it is)
// Writes  public/backgrounds/dombit-school.webp             (about 1920 px wide, for laptops)
//         public/backgrounds/dombit-school-small.webp       (about 800 px wide, for phones)
//
// Both copies are turned upright and have ALL metadata (camera, GPS location, ...) removed. If the original photo is
// missing the script says so and stops; the site then simply shows the plain white / violet background instead
// (lib/site-settings-server.ts checks for the two files once when the server starts).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(ROOT, "design", "backgrounds", "dombit-school.jpg");
const outDir = path.join(ROOT, "public", "backgrounds");

if (!fs.existsSync(source)) {
  console.log(`No school photo found at ${path.relative(ROOT, source)}. Put the photo there and run this again.`);
  console.log("Until then the 'School photo' background falls back to the plain background.");
  process.exit(0);
}

fs.mkdirSync(outDir, { recursive: true });
const targets = [
  { file: "dombit-school.webp", width: 1920, quality: 72 },
  { file: "dombit-school-small.webp", width: 800, quality: 68 },
];
for (const t of targets) {
  const out = path.join(outDir, t.file);
  const info = await sharp(source, { limitInputPixels: 80_000_000 })
    .rotate() // follow the camera's orientation, then forget it
    .resize({ width: t.width, withoutEnlargement: true })
    .webp({ quality: t.quality })
    .toFile(out);
  console.log(`wrote ${path.relative(ROOT, out)} (${info.width}x${info.height}, ${Math.round(info.size / 1024)} KB)`);
}
