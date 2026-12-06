// Checking and re-encoding an avatar upload (a student's / teacher's own picture, or a role logo). SERVER ONLY.
//
// In this order: size (at most 1 MB, BEFORE decoding) -> the REAL type from the first bytes (JPEG, PNG, WebP only; SVG,
// GIF, HTML, text renamed .png are refused) -> decode with sharp (40 megapixel limit) -> turn upright, centre-crop to a
// square, resize to 256x256, encode as WebP with ALL metadata (camera, GPS, ...) dropped. Only the re-encoded bytes are
// ever stored; the uploaded bytes are discarded.
import sharp from "sharp";
import { detectImageType, SITE_IMAGE_MAX_PIXELS } from "./site-images";
import { AVATAR_MAX_BYTES, AVATAR_PIXELS } from "./avatars-view";

/** A problem the person can fix; `message` is plain English and safe to show. */
export class AvatarError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AvatarError";
  }
}

/** Check, decode and re-encode an upload into a 256x256 WebP. Throws AvatarError when it is refused. */
export async function processAvatarImage(bytes: Uint8Array): Promise<Buffer> {
  if (!bytes || bytes.length === 0) throw new AvatarError("The file is empty.");
  if (bytes.length > AVATAR_MAX_BYTES) throw new AvatarError("The picture is too big. The limit is 1 MB.");
  if (!detectImageType(bytes)) throw new AvatarError("Only JPEG, PNG or WebP pictures can be used (SVG, GIF and other files are refused).");

  const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const open = () => sharp(input, { limitInputPixels: SITE_IMAGE_MAX_PIXELS, failOn: "error", animated: false });
  try {
    const meta = await open().metadata();
    if (!meta.width || !meta.height) throw new Error("no size");
    if (meta.width * meta.height > SITE_IMAGE_MAX_PIXELS) throw new AvatarError("The picture has too many pixels.");
  } catch (err) {
    if (err instanceof AvatarError) throw err;
    throw new AvatarError("The picture could not be read. Please save it again as JPEG, PNG or WebP and try once more.");
  }
  try {
    // rotate() applies the EXIF orientation; sharp keeps NO metadata unless withMetadata() is called (it never is).
    return await open()
      .rotate()
      .resize({ width: AVATAR_PIXELS, height: AVATAR_PIXELS, fit: "cover", position: "centre" })
      .webp({ quality: 80 })
      .toBuffer();
  } catch {
    throw new AvatarError("The picture could not be processed. Please try a different file.");
  }
}
