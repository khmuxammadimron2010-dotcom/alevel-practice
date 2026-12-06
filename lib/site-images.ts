// Pictures the Main Admin uploads on /admin/personalize: a background photo or a PNG logo. SERVER ONLY.
//
// Safety, in this order:
//  1. size: at most 3 MB, checked BEFORE anything tries to decode the file;
//  2. type: the REAL type is read from the file's first bytes (JPEG, PNG or WebP only; a logo must be PNG). The file
//     name and the MIME type the browser claims are ignored, so an SVG / HTML / GIF file "called" .png is refused;
//  3. decode with sharp (refused if it cannot be decoded, or if it has more than 40 megapixels: a "decompression bomb");
//  4. re-encode: turned upright (EXIF orientation), ALL metadata dropped (camera, GPS location, ...), resized.
// Only the re-encoded bytes are stored, never the uploaded ones.
//
// The role check is NOT done here: the page / action calls requireAdmin() first.
import crypto from "node:crypto";
import sharp from "sharp";
import { query } from "./db";

export type SiteImageKind = "background" | "logo";

export const SITE_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
export const SITE_IMAGE_MAX_PIXELS = 40_000_000;
export const BACKGROUND_FULL_WIDTH = 1920;
export const BACKGROUND_SMALL_WIDTH = 800;
export const LOGO_MAX_SIZE = 512;

/** A problem the admin can fix; `message` is plain English and safe to show. */
export class SiteImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SiteImageError";
  }
}

export type DetectedType = "jpeg" | "png" | "webp";

/** The real type from the magic bytes, or null for anything else (SVG, GIF, HTML, text, ...). */
export function detectImageType(bytes: Uint8Array): DetectedType | null {
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length >= 8 && png.every((v, i) => b[i] === v)) return "png";
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  return null;
}

export interface ProcessedSiteImage {
  kind: SiteImageKind;
  mime: "image/webp" | "image/png";
  full: Buffer;
  /** phone-sized copy (backgrounds only) */
  small: Buffer | null;
  width: number;
  height: number;
  sha256: string;
}

/** Check, decode and re-encode an upload. Throws SiteImageError with a plain-English message when it is refused. */
export async function processSiteImage(kind: SiteImageKind, bytes: Uint8Array): Promise<ProcessedSiteImage> {
  if (kind !== "background" && kind !== "logo") throw new SiteImageError("Unknown kind of picture.");
  if (!bytes || bytes.length === 0) throw new SiteImageError("The file is empty.");
  // 1. size BEFORE decoding
  if (bytes.length > SITE_IMAGE_MAX_BYTES) throw new SiteImageError("The picture is too big. The limit is 3 MB.");
  // 2. the real type
  const type = detectImageType(bytes);
  if (!type) throw new SiteImageError("Only JPEG, PNG or WebP pictures can be used (SVG, GIF and other files are refused).");
  if (kind === "logo" && type !== "png") throw new SiteImageError("The logo must be a PNG picture.");

  // 3. decode (sharp refuses anything it cannot read; limitInputPixels stops huge images)
  const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const open = () => sharp(input, { limitInputPixels: SITE_IMAGE_MAX_PIXELS, failOn: "error", animated: false });
  try {
    const meta = await open().metadata();
    if (!meta.width || !meta.height) throw new Error("no size");
    if (meta.width * meta.height > SITE_IMAGE_MAX_PIXELS) throw new SiteImageError("The picture has too many pixels (the limit is 40 megapixels).");
  } catch (err) {
    if (err instanceof SiteImageError) throw err;
    throw new SiteImageError("The picture could not be read. Please save it again as JPEG, PNG or WebP and try once more.");
  }

  // 4. re-encode: rotate() applies the EXIF orientation; sharp keeps NO metadata unless asked (no withMetadata()).
  try {
    if (kind === "logo") {
      const { data, info } = await open()
        .rotate()
        .resize({ width: LOGO_MAX_SIZE, height: LOGO_MAX_SIZE, fit: "inside", withoutEnlargement: true })
        .png({ compressionLevel: 9 })
        .toBuffer({ resolveWithObject: true });
      return { kind, mime: "image/png", full: data, small: null, width: info.width, height: info.height, sha256: sha256(data) };
    }
    const full = await open()
      .rotate()
      .resize({ width: BACKGROUND_FULL_WIDTH, withoutEnlargement: true })
      .webp({ quality: 72 })
      .toBuffer({ resolveWithObject: true });
    const small = await open()
      .rotate()
      .resize({ width: BACKGROUND_SMALL_WIDTH, withoutEnlargement: true })
      .webp({ quality: 68 })
      .toBuffer();
    return { kind, mime: "image/webp", full: full.data, small, width: full.info.width, height: full.info.height, sha256: sha256(full.data) };
  } catch (err) {
    if (err instanceof SiteImageError) throw err;
    throw new SiteImageError("The picture could not be processed. Please try a different file.");
  }
}

function sha256(data: Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/** Process and store an upload; returns the new site_images id. The caller has already checked requireAdmin(). */
export async function storeSiteImage(kind: SiteImageKind, bytes: Uint8Array, userId: number | null): Promise<number> {
  const img = await processSiteImage(kind, bytes);
  const rows = await query<{ id: number }>(
    `INSERT INTO site_images (kind, mime, full_data, small_data, width, height, full_bytes, small_bytes, sha256, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [img.kind, img.mime, img.full, img.small, img.width, img.height, img.full.length, img.small?.length ?? null, img.sha256, userId],
  );
  return Number(rows[0].id);
}

/** Bytes for the public image route. `small` falls back to the full picture (a logo has no small copy). */
export async function getSiteImage(id: number, size: "full" | "small"): Promise<{ data: Buffer; mime: string } | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const rows = await query<{ data: Uint8Array; mime: string }>(
    size === "small"
      ? "SELECT COALESCE(small_data, full_data) AS data, mime FROM site_images WHERE id = $1 AND kind IN ('background', 'logo')"
      : "SELECT full_data AS data, mime FROM site_images WHERE id = $1 AND kind IN ('background', 'logo')",
    [id],
  );
  return rows[0] ? { data: Buffer.from(rows[0].data), mime: rows[0].mime } : null;
}

/** Whether a site image of this kind exists (used before saving settings that point at it). */
export async function siteImageExists(id: number, kind: SiteImageKind): Promise<boolean> {
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  const rows = await query("SELECT 1 FROM site_images WHERE id = $1 AND kind = $2", [id, kind]);
  return rows.length > 0;
}
