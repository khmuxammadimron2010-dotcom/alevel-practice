// Reading and checking a picture multiple-choice pack (pure: no database). Every refusal must name where the problem is,
// and the correct letters must become the numbers 0..3.
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { MAX_PICTURE_BYTES, parsePictureMcqPack, sniffPictureType, verifyPictures } from "@/lib/admin/picture-mcq-pack";

let webp: Buffer;
let jpeg: Buffer;
let png: Buffer;

/** A picture with noise so it is not tiny (a flat one would be only a few bytes). */
async function noise(format: "webp" | "jpeg" | "png", width = 320, height = 120): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  let seed = 12345;
  for (let i = 0; i < raw.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    raw[i] = seed >> 16;
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })[format]().toBuffer();
}

beforeAll(async () => {
  webp = await noise("webp");
  jpeg = await noise("jpeg");
  png = await noise("png");
});

const q = (over: Record<string, unknown> = {}, image: Buffer = webp) => ({
  topic: "3 Enzymes",
  level: "AS",
  source_label: "May/June 2020 · Paper 11 · Question 12",
  paper: "9700_s20_qp_11",
  question_number: 12,
  answer: "C",
  image_type: "image/webp",
  image_base64: image.toString("base64"),
  ...over,
});
const pack = (questions: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ format: "picture-mcq-pack", version: 1, questions, ...extra });

describe("a good pack", () => {
  it("is read: letters become 0..3, topic and level come from the file, the picture's real type is used", () => {
    const r = parsePictureMcqPack(
      pack([
        q({ answer: "A", source_label: "L1" }),
        q({ answer: "B", source_label: "L2", image_type: "image/jpeg" }, jpeg),
        q({ answer: "C", source_label: "L3", image_type: "image/png" }, png),
        q({ answer: "D", source_label: "L4", level: "A2" }),
      ]),
    );
    expect(r.errors).toEqual([]);
    expect(r.fatal).toBeUndefined();
    expect(r.questions.map((x) => x.correctOption)).toEqual([0, 1, 2, 3]);
    expect(r.questions.map((x) => x.imageType)).toEqual(["image/webp", "image/jpeg", "image/png", "image/webp"]);
    expect(r.questions[0]).toMatchObject({ topic: "3 Enzymes", level: "AS", text: "L1" });
    expect(r.questions[3].level).toBe("A2");
    expect(r.questions[0].imageVersion).toMatch(/^[0-9a-f]{12}$/);
  });

  it("extra fields written by the script (serial, pages, sizes) are ignored", () => {
    const r = parsePictureMcqPack(pack([q({ serial: 461, pages: [2], image_width: 1200, image_bytes: 5, image_sha256: "x" })]));
    expect(r.errors).toEqual([]);
    expect(r.questions).toHaveLength(1);
  });

  it("sniffs real types from bytes", () => {
    expect(sniffPictureType(webp)).toBe("image/webp");
    expect(sniffPictureType(jpeg)).toBe("image/jpeg");
    expect(sniffPictureType(png)).toBe("image/png");
    expect(sniffPictureType(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>".padEnd(600, " ")))).toBeNull();
    expect(sniffPictureType(Buffer.from("GIF89a".padEnd(600, "x")))).toBeNull();
  });

  it("really decodes the pictures", async () => {
    const r = parsePictureMcqPack(pack([q()]));
    expect(await verifyPictures(r.questions)).toEqual([]);
  });
});

describe("a bad file is refused as a whole, with where the problem is", () => {
  it("not JSON, wrong format, wrong version, no questions, too many", () => {
    expect(parsePictureMcqPack("not json").fatal).toMatch(/valid JSON/);
    expect(parsePictureMcqPack(JSON.stringify({ format: "topical-pack", version: 1, questions: [q()] })).fatal).toMatch(/picture-mcq-pack/);
    expect(parsePictureMcqPack(JSON.stringify({ format: "picture-mcq-pack", version: 2, questions: [q()] })).fatal).toMatch(/version/);
    expect(parsePictureMcqPack(pack([])).fatal).toMatch(/no questions/);
    expect(parsePictureMcqPack("null").fatal).toBeDefined();
    expect(parsePictureMcqPack("[]").fatal).toBeDefined();
    expect(parsePictureMcqPack(pack(Array.from({ length: 501 }, (_, i) => q({ source_label: `L${i}` })))).fatal).toMatch(/more than 500/);
  });

  const bad: [string, Record<string, unknown>, RegExp][] = [
    ["a letter that is not A-D", { answer: "E" }, /one letter A, B, C or D/],
    ["a lower-case letter", { answer: "a" }, /one letter A, B, C or D/],
    ["two letters", { answer: "AB" }, /one letter/],
    ["a missing letter", { answer: undefined }, /one letter/],
    ["a number as the letter", { answer: 2 }, /one letter/],
    ["a level that is not AS or A2", { level: "A" }, /AS or A2/],
    ["a missing topic", { topic: "" }, /topic/],
    ["a topic over 100 characters", { topic: "x".repeat(101) }, /topic/],
    ["a label with a control character", { source_label: "a\u0000b" }, /source label/],
    ["a label over 200 characters", { source_label: "x".repeat(201) }, /source label/],
    ["a strange paper code", { paper: "../../etc/passwd" }, /paper code/],
    ["a question number of 0", { question_number: 0 }, /question number/],
    ["a question number that is text", { question_number: "12" }, /question number/],
    ["a picture that is not base64", { image_base64: "!!!!not base64!!!!" }, /base64/],
    ["a missing picture", { image_base64: undefined }, /picture/],
    ["a picture that is far too small", { image_base64: Buffer.from("RIFF1234WEBPxx").toString("base64") }, /too small/],
    ["a claimed type that is not the real type", { image_type: "image/png" }, /really is image\/webp/],
  ];
  for (const [name, over, pattern] of bad) {
    it(`refuses ${name}`, () => {
      const r = parsePictureMcqPack(pack([q(), q({ source_label: "second", ...over })]));
      expect(r.errors).toHaveLength(1);
      expect(r.errors[0]).toMatch(/^Question 2/);
      expect(r.errors[0]).toMatch(pattern);
    });
  }

  it("refuses an SVG, a GIF and HTML saved as a picture, whatever name or type they claim", () => {
    for (const body of ["<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>", "GIF89a", "<html><script>alert(1)</script></html>", "%PDF-1.4"]) {
      const fake = Buffer.from(body.padEnd(900, " "));
      const r = parsePictureMcqPack(pack([q({ image_type: "image/webp" }, fake)]));
      expect(r.errors[0]).toMatch(/not a WebP, JPEG or PNG/);
    }
  });

  it("refuses a picture over the size limit", () => {
    const big = Buffer.concat([webp, Buffer.alloc(MAX_PICTURE_BYTES + 10, 7)]);
    expect(parsePictureMcqPack(pack([q({}, big)])).errors[0]).toMatch(/bigger than/);
  });

  it("refuses the same question twice (same topic, level and label), but the same label in another topic or level is fine", () => {
    expect(parsePictureMcqPack(pack([q(), q()])).errors[0]).toMatch(/appears twice/);
    expect(parsePictureMcqPack(pack([q(), q({ topic: "4 Cell membranes" }), q({ level: "A2" })])).errors).toEqual([]);
  });

  it("a damaged image with the right first bytes is caught by the real decode", async () => {
    const damaged = Buffer.concat([webp.subarray(0, 40), Buffer.alloc(900, 3)]);
    const r = parsePictureMcqPack(pack([q({}, damaged)]));
    expect(r.errors).toEqual([]); // the bytes look like a WebP...
    const problems = await verifyPictures(r.questions);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/cannot be read/);
  });

  it("a picture that is the wrong size is refused", async () => {
    const tiny = await noise("png", 60, 40);
    const wide = await noise("png", 2600, 30);
    for (const image of [tiny, wide]) {
      const r = parsePictureMcqPack(pack([q({ image_type: "image/png" }, image)]));
      expect(r.errors).toEqual([]);
      expect((await verifyPictures(r.questions))[0]).toMatch(/pixels/);
    }
  });

  it("reports at most 100 problems", () => {
    const r = parsePictureMcqPack(pack(Array.from({ length: 200 }, (_, i) => q({ source_label: `L${i}`, answer: "Z" }))));
    expect(r.errors).toHaveLength(100);
  });
});
