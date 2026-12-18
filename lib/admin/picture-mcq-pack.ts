// Reading a "picture multiple-choice pack": ONE json file made by scripts/make_picture_mcq_pack.py from a Cambridge topical PDF.
// Admin code (lib/admin/): the pack holds the ANSWER KEY, which students must never see. Pure functions except the picture decode
// check (sharp), no database.
//
// Shape of the file:
//   { "format": "picture-mcq-pack", "version": 1,
//     "questions": [ { "topic": "3 Enzymes", "level": "AS", "source_label": "May/June 2020 · Paper 11 · Question 12",
//                      "paper": "9700_s20_qp_11", "question_number": 12, "answer": "C",
//                      "image_type": "image/webp", "image_base64": "..." } ] }
// (the script writes more fields, such as the serial number; they are ignored here)
//
// Every problem in the file is reported with where it is, and NOTHING is imported if there is one.
import crypto from "node:crypto";
import sharp from "sharp";

export type PictureMcqQuestion = {
  topic: string; // "3 Enzymes"
  level: "AS" | "A2";
  text: string; // the source line students read above the picture; it also identifies the question on a re-upload
  correctOption: number; // 0 = A ... 3 = D (stored only in the teacher-side table)
  image: Buffer;
  imageType: "image/webp" | "image/jpeg" | "image/png";
  imageVersion: string; // short hash of the picture bytes (goes in the picture address, so a new picture is not hidden by the cache)
};

export type PictureMcqResult = {
  questions: PictureMcqQuestion[];
  errors: string[]; // each one says where the problem is; empty = the file is fine
  fatal?: string; // the file is not a picture multiple-choice pack at all
};

export const MAX_PICTURE_PACK_BYTES = 25 * 1024 * 1024; // the upload limit (the page and the route use the same number)
export const MAX_PICTURE_PACK_QUESTIONS = 500;
export const MAX_PICTURE_BYTES = 700_000; // one question picture (the script's pictures are about 60 KB)
const MIN_PICTURE_BYTES = 500;
const MAX_ERRORS = 100;
const LETTERS = "ABCD";
const PAPER_RE = /^\d{4}_[a-z]\d{2}_qp_\d{2}$/;
// Plain text only: no control characters (they could break the page or a log line).
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** The real type of a picture from its first bytes (the claimed type in the file is never trusted). */
export function sniffPictureType(bytes: Buffer): PictureMcqQuestion["imageType"] | null {
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  return null;
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "" || text.length > max || CONTROL_RE.test(text)) return null;
  return text;
}

/** Strict base64 (the standard alphabet, correct padding). Node's decoder would silently skip junk, so check the text first. */
function decodeBase64(value: unknown): Buffer | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_PICTURE_BYTES * 1.4 || value.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  return Buffer.from(value, "base64");
}

/** Check the JSON and every question (without decoding the pictures: see verifyPictures). */
export function parsePictureMcqPack(file: string): PictureMcqResult {
  let data: unknown;
  try {
    data = JSON.parse(file);
  } catch {
    return { questions: [], errors: [], fatal: "This is not a pack file: it is not valid JSON. Upload the .pack.json file the script made." };
  }
  const root = data as { format?: unknown; version?: unknown; questions?: unknown };
  if (!root || typeof root !== "object" || root.format !== "picture-mcq-pack") {
    return { questions: [], errors: [], fatal: 'This is not a picture multiple-choice pack ("format" must be "picture-mcq-pack").' };
  }
  if (root.version !== 1) return { questions: [], errors: [], fatal: "This pack has a version this site does not understand." };
  if (!Array.isArray(root.questions) || root.questions.length === 0) return { questions: [], errors: [], fatal: "The pack has no questions in it." };
  if (root.questions.length > MAX_PICTURE_PACK_QUESTIONS) {
    return { questions: [], errors: [], fatal: `The pack has more than ${MAX_PICTURE_PACK_QUESTIONS} questions. Please make smaller packs (one topic each).` };
  }

  const errors: string[] = [];
  const questions: PictureMcqQuestion[] = [];
  const seen = new Set<string>();
  const fail = (message: string) => {
    if (errors.length < MAX_ERRORS) errors.push(message);
  };

  (root.questions as Record<string, unknown>[]).forEach((q, index) => {
    const where = `Question ${index + 1}${q && typeof q.source_label === "string" ? ` (${q.source_label.slice(0, 60)})` : ""}`;
    if (!q || typeof q !== "object" || Array.isArray(q)) return fail(`${where}: it is not an object`);

    const topic = cleanText(q.topic, 100);
    const text = cleanText(q.source_label, 200);
    if (!topic) return fail(`${where}: the topic is missing, too long (over 100 characters) or has odd characters`);
    if (!text) return fail(`${where}: the source label is missing, too long (over 200 characters) or has odd characters`);
    if (q.level !== "AS" && q.level !== "A2") return fail(`${where}: the level must be AS or A2`);
    if (typeof q.answer !== "string" || q.answer.length !== 1 || !LETTERS.includes(q.answer)) {
      return fail(`${where}: the correct answer must be one letter A, B, C or D`);
    }
    // The paper code and question number are optional extras (the script writes them), but when they are there they must look right.
    if (q.paper !== undefined && (typeof q.paper !== "string" || !PAPER_RE.test(q.paper))) return fail(`${where}: the paper code is not like 9700_s20_qp_11`);
    if (q.question_number !== undefined && (!Number.isInteger(q.question_number) || (q.question_number as number) < 1 || (q.question_number as number) > 200)) {
      return fail(`${where}: the question number must be a whole number from 1 to 200`);
    }

    const image = decodeBase64(q.image_base64);
    if (!image) return fail(`${where}: the picture is missing or is not valid base64`);
    if (image.length < MIN_PICTURE_BYTES) return fail(`${where}: the picture is too small to be a question`);
    if (image.length > MAX_PICTURE_BYTES) return fail(`${where}: the picture is bigger than ${MAX_PICTURE_BYTES / 1000} KB`);
    const imageType = sniffPictureType(image);
    if (!imageType) return fail(`${where}: the picture is not a WebP, JPEG or PNG image`);
    if (q.image_type !== undefined && q.image_type !== imageType) return fail(`${where}: the picture says it is ${String(q.image_type)} but it really is ${imageType}`);

    const key = `${topic.toLowerCase()}\u0000${q.level}\u0000${text.toLowerCase()}`;
    if (seen.has(key)) return fail(`${where}: the same question appears twice in this pack`);
    seen.add(key);

    questions.push({
      topic,
      level: q.level,
      text,
      correctOption: LETTERS.indexOf(q.answer),
      image,
      imageType,
      imageVersion: crypto.createHash("sha256").update(image).digest("hex").slice(0, 12),
    });
  });

  return { questions, errors };
}

/**
 * Really decode every picture (a corrupt or fake image is refused, not stored) and check its size. Returns problems, if any.
 * Decoding runs one picture at a time so a big pack never holds many decoded images in memory.
 */
export async function verifyPictures(questions: PictureMcqQuestion[]): Promise<string[]> {
  const problems: string[] = [];
  for (const [index, q] of questions.entries()) {
    try {
      const info = await sharp(q.image, { limitInputPixels: 40_000_000 }).metadata();
      const { width = 0, height = 0 } = info;
      if (width < 200 || width > 2500 || height < 20 || height > 5000) {
        problems.push(`Question ${index + 1} (${q.text.slice(0, 60)}): the picture is ${width} x ${height} pixels; expected 200-2500 wide and 20-5000 high`);
        continue;
      }
      await sharp(q.image, { limitInputPixels: 40_000_000 }).raw().toBuffer(); // a full decode: damaged files fail here
    } catch {
      problems.push(`Question ${index + 1} (${q.text.slice(0, 60)}): the picture cannot be read (it is damaged or not a real image)`);
    }
    if (problems.length >= MAX_ERRORS) break;
  }
  return problems;
}
