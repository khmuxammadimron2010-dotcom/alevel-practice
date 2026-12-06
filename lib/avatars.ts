// Student / teacher logos (avatars), SERVER ONLY. The pure rules live in lib/avatars-view.ts (re-exported here).
//
// These functions do NOT check who is calling for the admin-only ones (storeRoleLogo, removeAvatarAsAdmin): the page /
// action calls requireAdmin() first. saveOwnAvatar / removeOwnAvatar act on the user the caller passes in, which the
// caller must take from the SESSION, never from the browser.
import crypto from "node:crypto";
import { query, withTransaction } from "./db";
import { LIMITS, consumeRateLimit } from "./rate-limit";
import { AvatarError, processAvatarImage } from "./avatar-images";
import { getFreshSiteSettings, writeAudit } from "./site-settings-server";
import { personalPicturesOn, type AvatarViewer } from "./avatars-view";

export * from "./avatars-view";
export { AvatarError };

const HOUR_SECONDS = 60 * 60;

/** Save the user's OWN picture. Throws AvatarError (plain English) when it is not allowed or the file is refused. */
export async function saveOwnAvatar(user: AvatarViewer, bytes: Buffer): Promise<void> {
  if (user.role === "admin") throw new AvatarError("The Main Admin uses the school logo.");
  const settings = await getFreshSiteSettings(); // the switch must be checked against the database, not the cache
  if (!personalPicturesOn(user.role, settings)) throw new AvatarError("Personal pictures are switched off.");
  if (!(await consumeRateLimit(`avatar:upload:user:${user.id}`, LIMITS.avatarUploadsPerHour, HOUR_SECONDS))) {
    throw new AvatarError("You have changed your picture too many times. Please try again in an hour.");
  }
  const webp = await processAvatarImage(bytes); // size / type / decode checks happen here, BEFORE anything is stored
  const version = Date.now();
  await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO user_avatars (user_id, data, mime, updated_at) VALUES ($1, $2, 'image/webp', now())
       ON CONFLICT (user_id) DO UPDATE SET data = EXCLUDED.data, mime = 'image/webp', updated_at = now()`,
      [user.id, webp],
    );
    await client.query("UPDATE users SET avatar_version = $2 WHERE id = $1", [user.id, version]);
    await writeAudit(client as never, user.id, "avatar-add", { userId: user.id, bytes: webp.length, sha256: crypto.createHash("sha256").update(webp).digest("hex") });
  });
}

async function removeAvatar(targetUserId: number, actorId: number, own: boolean): Promise<void> {
  await withTransaction(async (client) => {
    await client.query("DELETE FROM user_avatars WHERE user_id = $1", [targetUserId]);
    await client.query("UPDATE users SET avatar_version = NULL WHERE id = $1", [targetUserId]);
    await writeAudit(client as never, actorId, "avatar-remove", { userId: targetUserId, by: own ? "self" : "admin" });
  });
}

/** The user removes their OWN picture (allowed even when the switch is off). */
export async function removeOwnAvatar(user: AvatarViewer): Promise<void> {
  await removeAvatar(user.id, user.id, true);
}

/** Main Admin removes anyone's picture (audit row names the target). */
export async function removeAvatarAsAdmin(adminId: number, targetUserId: number): Promise<void> {
  if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0) throw new AvatarError("That person was not found.");
  const rows = await query("SELECT 1 FROM users WHERE id = $1", [targetUserId]);
  if (rows.length === 0) throw new AvatarError("That person was not found.");
  await removeAvatar(targetUserId, adminId, false);
}

/** Upload a role logo (student|teacher) for the Main Admin: 1 MB, real type, 256x256 WebP; returns site_images.id. */
export async function storeRoleLogo(role: "student" | "teacher", bytes: Buffer, adminId: number): Promise<number> {
  if (role !== "student" && role !== "teacher") throw new AvatarError("Unknown role.");
  const webp = await processAvatarImage(bytes);
  const kind = role === "student" ? "student_logo" : "teacher_logo";
  const rows = await query<{ id: number }>(
    `INSERT INTO site_images (kind, mime, full_data, small_data, width, height, full_bytes, small_bytes, sha256, created_by)
     VALUES ($1, 'image/webp', $2, NULL, 256, 256, $3, NULL, $4, $5) RETURNING id`,
    [kind, webp, webp.length, crypto.createHash("sha256").update(webp).digest("hex"), adminId],
  );
  const id = Number(rows[0].id);
  await writeAudit(null, adminId, "role-logo", { role, imageId: id, bytes: webp.length });
  return id;
}

/** The stored personal picture bytes (WebP) or null. No visibility check: the route does that. */
export async function getAvatarBytes(userId: number): Promise<Buffer | null> {
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  const rows = await query<{ data: Uint8Array }>("SELECT data FROM user_avatars WHERE user_id = $1", [userId]);
  return rows[0] ? Buffer.from(rows[0].data) : null;
}

/** The uploaded role logo (WebP) if that role currently uses "upload", else null. Reads the given (fresh) settings. */
export async function getRoleLogoBytes(role: "student" | "teacher", settings: { studentLogo: string; studentLogoImageId: number | null; teacherLogo: string; teacherLogoImageId: number | null }): Promise<Buffer | null> {
  const choice = role === "student" ? settings.studentLogo : settings.teacherLogo;
  const id = role === "student" ? settings.studentLogoImageId : settings.teacherLogoImageId;
  if (choice !== "upload" || !id) return null;
  const kind = role === "student" ? "student_logo" : "teacher_logo";
  const rows = await query<{ data: Uint8Array }>("SELECT full_data AS data FROM site_images WHERE id = $1 AND kind = $2", [id, kind]);
  return rows[0] ? Buffer.from(rows[0].data) : null;
}
