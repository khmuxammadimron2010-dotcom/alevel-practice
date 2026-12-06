// Pictures uploaded on /admin/personalize (lib/site-images.ts processSiteImage). Real images are made with sharp here;
// nothing is stored (the database part is in tests/site-settings-db.test.ts).
import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";

// processSiteImage never touches the database, but the module imports lib/db: give it the "no database" stand-in.
vi.mock("@/lib/db", () => ({ query: vi.fn(async () => { throw new Error("no database in this test"); }) }));

import {
  BACKGROUND_FULL_WIDTH,
  BACKGROUND_SMALL_WIDTH,
  LOGO_MAX_SIZE,
  SITE_IMAGE_MAX_BYTES,
  SiteImageError,
  detectImageType,
  processSiteImage,
} from "../lib/site-images";

const solid = (width: number, height: number, alpha = 1) =>
  sharp({ create: { width, height, channels: 4, background: { r: 98, g: 54, b: 151, alpha } } });

async function jpegWithMetadata(width = 2400, height = 1200): Promise<Buffer> {
  return solid(width, height)
    .jpeg({ quality: 80 })
    .withMetadata({ orientation: 6 }) // "rotate 90 degrees" in the EXIF data
    .withExif({ IFD0: { Copyright: "secret-camera-owner", Artist: "someone" } })
    .toBuffer();
}

async function refused(kind: "background" | "logo", bytes: Uint8Array): Promise<string> {
  try {
    await processSiteImage(kind, bytes);
  } catch (err) {
    expect(err).toBeInstanceOf(SiteImageError);
    return (err as Error).message;
  }
  throw new Error("the picture was accepted");
}

describe("the real type is read from the file's first bytes", () => {
  it("knows JPEG, PNG and WebP, and nothing else", async () => {
    expect(detectImageType(await solid(4, 4).jpeg().toBuffer())).toBe("jpeg");
    expect(detectImageType(await solid(4, 4).png().toBuffer())).toBe("png");
    expect(detectImageType(await solid(4, 4).webp().toBuffer())).toBe("webp");
    expect(detectImageType(await solid(4, 4).gif().toBuffer())).toBeNull();
    expect(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(detectImageType(Buffer.from("<!doctype html><script>alert(1)</script>"))).toBeNull();
    expect(detectImageType(Buffer.from("RIFF0000WAVEfmt "))).toBeNull();
    expect(detectImageType(new Uint8Array())).toBeNull();
  });
});

describe("accepted pictures are re-encoded", () => {
  it("a JPEG background: full WebP at most 1920 wide + a small WebP at most 800 wide, upright, with NO metadata", async () => {
    const out = await processSiteImage("background", await jpegWithMetadata());
    expect(out.mime).toBe("image/webp");
    expect(detectImageType(out.full)).toBe("webp");
    expect(detectImageType(out.small!)).toBe("webp");
    const full = await sharp(out.full).metadata();
    const small = await sharp(out.small!).metadata();
    // EXIF said "rotate 90": the 2400x1200 picture becomes 1200x2400 (portrait), then fits the width limits
    expect(full.width).toBe(1200);
    expect(full.height).toBe(2400);
    expect(small.width).toBe(BACKGROUND_SMALL_WIDTH);
    for (const m of [full, small]) {
      expect(m.exif).toBeUndefined();
      expect(m.icc).toBeUndefined();
      expect(m.xmp).toBeUndefined();
      expect(m.orientation ?? 1).toBe(1);
    }
    expect(out.full.includes(Buffer.from("secret-camera-owner"))).toBe(false);
    expect(out.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect([out.width, out.height]).toEqual([1200, 2400]);
  });

  it("a wide PNG or WebP background is scaled down to 1920 / 800 wide (never up)", async () => {
    const wide = await processSiteImage("background", await solid(3000, 1000).png().toBuffer());
    expect((await sharp(wide.full).metadata()).width).toBe(BACKGROUND_FULL_WIDTH);
    expect((await sharp(wide.small!).metadata()).width).toBe(BACKGROUND_SMALL_WIDTH);
    const tiny = await processSiteImage("background", await solid(300, 200).webp().toBuffer());
    expect((await sharp(tiny.full).metadata()).width).toBe(300);
  });

  it("a PNG logo stays a PNG (transparency kept), at most 512 px", async () => {
    const out = await processSiteImage("logo", await solid(1181, 1320, 0.5).png().toBuffer());
    expect(out.mime).toBe("image/png");
    expect(out.small).toBeNull();
    const m = await sharp(out.full).metadata();
    expect(m.format).toBe("png");
    expect(m.hasAlpha).toBe(true);
    expect(Math.max(m.width!, m.height!)).toBe(LOGO_MAX_SIZE);
  });

  it("a PNG with a .jpg name / wrong claimed type is fine: only the bytes count", async () => {
    // (processSiteImage is never told the name or the MIME type, on purpose)
    const out = await processSiteImage("background", await solid(50, 50).png().toBuffer());
    expect(out.mime).toBe("image/webp");
  });
});

describe("refused pictures", () => {
  it("SVG, HTML, text and GIF are refused whatever they claim to be", async () => {
    expect(await refused("background", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toMatch(/JPEG, PNG or WebP/);
    expect(await refused("logo", Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'))).toMatch(/JPEG, PNG or WebP/);
    expect(await refused("background", Buffer.from("<!doctype html><html><script>alert(1)</script></html>"))).toMatch(/JPEG, PNG or WebP/);
    expect(await refused("background", Buffer.from("just some text"))).toMatch(/JPEG, PNG or WebP/);
    expect(await refused("background", await solid(20, 20).gif().toBuffer())).toMatch(/JPEG, PNG or WebP/);
    expect(await refused("background", new Uint8Array())).toMatch(/empty/);
  });

  it("a file that only STARTS like a PNG but is not a picture is refused when it is decoded", async () => {
    const fake = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("<svg onload=alert(1)>")]);
    expect(await refused("background", fake)).toMatch(/could not be read/);
  });

  it("more than 3 MB is refused BEFORE anything decodes it", async () => {
    const spy = vi.spyOn(sharp.prototype, "metadata");
    const big = Buffer.alloc(SITE_IMAGE_MAX_BYTES + 1);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(big);
    expect(await refused("background", big)).toMatch(/too big.*3 MB/);
    expect(spy).not.toHaveBeenCalled();
    // (and the spy really watches decoding: a normal picture does call it)
    await processSiteImage("background", await solid(10, 10).png().toBuffer());
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("the logo must be a PNG", async () => {
    expect(await refused("logo", await solid(100, 100).jpeg().toBuffer())).toMatch(/logo must be a PNG/);
    expect(await refused("logo", await solid(100, 100).webp().toBuffer())).toMatch(/logo must be a PNG/);
  });

  it("a picture with too many pixels (a 'decompression bomb') is refused", async () => {
    // 9000 x 5000 = 45 megapixels of one colour: a tiny file that would need a lot of memory to open
    const bomb = await sharp({ create: { width: 9000, height: 5000, channels: 3, background: "#ffffff" } }).png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.length).toBeLessThan(SITE_IMAGE_MAX_BYTES);
    expect(await refused("background", bomb)).toMatch(/too many pixels|could not be read/);
  });

  it("an unknown kind is refused", async () => {
    expect(await refused("favicon" as never, await solid(10, 10).png().toBuffer())).toMatch(/Unknown kind/);
  });
});
