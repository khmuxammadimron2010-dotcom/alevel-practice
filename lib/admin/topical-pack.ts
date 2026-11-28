// Reading a "topical pack": a single HTML file (made from Cambridge past papers) whose data is
// JSON inside <script id="data" type="application/json">. Pure functions, no database.
//
// Shape of the JSON:
//   { chapters: [ { n, name, subs: [ { code, name, qs: [
//       { id, n, src, code, oq, parts: [{ l, m }], q: [pngBase64, width, height], ms: [pngBase64, width, height] }
//   ] } ] } ] }
//
//   src   = "May/June 2021 · Paper 11 · Question 1"     (where the question comes from)
//   parts = the parts shown, each with its label "(c)(i)" and its marks
//   q     = the QUESTION as a PNG picture;  ms = the official MARK SCHEME as a PNG picture
//
// Every problem in the file is reported (with where it is), and nothing is imported if there is one.
import crypto from "node:crypto";

export type PackQuestion = {
  topic: string; // "1.1 Data representation": subtopic code + name (sorts in syllabus order)
  text: string; // what students read above the picture; also what identifies the question on re-upload
  maxMarks: number;
  image: Buffer; // the question picture (PNG)
  imageVersion: string; // short hash of the picture
  schemeImage: Buffer; // the official mark scheme picture (PNG)
};

export type PackResult = {
  questions: PackQuestion[];
  errors: string[]; // each one says where the problem is; empty = the file is fine
  fatal?: string; // the file is not a topical pack at all
};

export const MAX_PACK_QUESTIONS = 3000;
const MAX_IMAGE_BYTES = 1_500_000;
const MAX_ERRORS = 100;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The JSON text of the pack, from the HTML file (or from a plain .json file). */
function extractJson(file: string): string | null {
  const trimmed = file.trimStart();
  if (trimmed.startsWith("{")) return trimmed; // a bare JSON file
  const open = file.indexOf('<script id="data" type="application/json">');
  if (open === -1) return null;
  const start = open + '<script id="data" type="application/json">'.length;
  const end = file.indexOf("</script>", start);
  return end === -1 ? null : file.slice(start, end);
}

/** The text students see above the question picture. */
export function questionText(src: string, parts: { l: string; m: number }[]): string {
  // Some questions have no part letters in the source (the label is just a dash "—"): then there
  // is nothing to label, so only give the marks.
  if (!parts.every((p) => /[A-Za-z0-9]/.test(p.l))) {
    const total = parts.reduce((sum, p) => sum + p.m, 0);
    return `${src}\nAnswer the question [${total}]`;
  }
  const list = parts.map((p) => `${p.l} [${p.m}]`).join(", ");
  return `${src}\nAnswer each part and start each answer with its label: ${list}`;
}

function decodePng(value: unknown, what: string, where: string, errors: string[]): Buffer | null {
  if (!Array.isArray(value) || typeof value[0] !== "string" || value[0].length === 0) {
    errors.push(`${where}: ${what} picture is missing`);
    return null;
  }
  const bytes = Buffer.from(value[0], "base64");
  if (bytes.length < 100 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    errors.push(`${where}: the ${what} picture is not a PNG image`);
    return null;
  }
  if (bytes.length > MAX_IMAGE_BYTES) {
    errors.push(`${where}: the ${what} picture is bigger than ${MAX_IMAGE_BYTES / 1_000_000} MB`);
    return null;
  }
  return bytes;
}

export function parseTopicalPack(file: string): PackResult {
  const json = extractJson(file);
  if (!json) {
    return { questions: [], errors: [], fatal: "This is not a topical pack file: its data block (<script id=\"data\">) was not found." };
  }
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return { questions: [], errors: [], fatal: "The data inside the file is damaged (it is not valid JSON)." };
  }
  const chapters = (data as { chapters?: unknown }).chapters;
  if (!Array.isArray(chapters) || chapters.length === 0) {
    return { questions: [], errors: [], fatal: "The file has no chapters in it." };
  }

  const questions: PackQuestion[] = [];
  const errors: string[] = [];
  const seen = new Set<string>(); // subtopic + wording: the same question twice would be ambiguous
  const fail = (message: string) => {
    if (errors.length < MAX_ERRORS) errors.push(message);
  };

  for (const chapter of chapters as Record<string, unknown>[]) {
    const subs = chapter?.subs;
    if (!Array.isArray(subs)) {
      fail(`Chapter ${String(chapter?.n)}: it has no subtopics`);
      continue;
    }
    for (const sub of subs as Record<string, unknown>[]) {
      const code = typeof sub?.code === "string" ? sub.code.trim() : "";
      const name = typeof sub?.name === "string" ? sub.name.trim() : "";
      if (!code || !name || !Array.isArray(sub?.qs)) {
        fail(`Chapter ${String(chapter?.n)}: a subtopic has no code, name or questions`);
        continue;
      }
      const topic = `${code} ${name}`;
      if (topic.length > 100) fail(`Subtopic "${topic.slice(0, 40)}…": the name is longer than 100 characters`);

      for (const q of sub.qs as Record<string, unknown>[]) {
        const where = `${topic} > ${String(q?.id ?? "?")}`;
        const src = typeof q?.src === "string" ? q.src.trim() : "";
        if (!src) {
          fail(`${where}: the question has no source line`);
          continue;
        }
        const rawParts = Array.isArray(q.parts) ? (q.parts as Record<string, unknown>[]) : [];
        const parts = rawParts.map((p) => ({ l: typeof p?.l === "string" ? p.l.trim() : "", m: Number(p?.m) }));
        if (parts.length === 0 || parts.some((p) => !p.l || !Number.isInteger(p.m) || p.m < 1)) {
          fail(`${where}: its parts need a label and a whole number of marks`);
          continue;
        }
        const maxMarks = parts.reduce((sum, p) => sum + p.m, 0);
        if (maxMarks > 100) {
          fail(`${where}: more than 100 marks in total`);
          continue;
        }

        const image = decodePng(q.q, "question", where, errors);
        const schemeImage = decodePng(q.ms, "mark scheme", where, errors);
        if (!image || !schemeImage) continue;

        const text = questionText(src, parts);
        const key = `${topic.toLowerCase()}\u0000${text.toLowerCase()}`;
        if (seen.has(key)) {
          fail(`${where}: the same question appears twice in this subtopic`);
          continue;
        }
        seen.add(key);
        questions.push({
          topic,
          text,
          maxMarks,
          image,
          imageVersion: crypto.createHash("sha256").update(image).digest("hex").slice(0, 12),
          schemeImage,
        });
        if (questions.length > MAX_PACK_QUESTIONS) {
          return { questions: [], errors: [], fatal: `The file has more than ${MAX_PACK_QUESTIONS} questions. Please split it.` };
        }
      }
    }
  }

  if (questions.length === 0 && errors.length === 0) return { questions, errors, fatal: "The file has no questions in it." };
  return { questions, errors };
}
