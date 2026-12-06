// The site's look ("Personalize your website"): reading and saving the one site_settings row. SERVER ONLY.
//
// Every page's layout calls getEffectiveSiteSettings(), so reading must be cheap: the settings are kept in memory and
// re-read from the database at most once a minute (the site runs as ONE server, see railway.json). A save or reset on
// this server updates the memory copy at once. If the database cannot be reached, the last good settings (or the
// built-in defaults) are used, so a database hiccup never breaks the pages.
//
// These functions do NOT check who is calling: the personalize page / actions call requireAdmin() first.
import fs from "node:fs";
import path from "node:path";
import { query, withTransaction } from "./db";
import {
  clampSettings,
  DEFAULT_SETTINGS,
  SCHOOL_BACKGROUND,
  siteBackgroundUrls,
  type SiteSettings,
} from "./site-settings";

export { siteBackgroundUrls };

/** How long a memory copy is trusted before the database is asked again. */
export const SETTINGS_CACHE_MS = 60_000;

type Cache = { settings: SiteSettings; at: number; loading: Promise<SiteSettings> | null; warned: boolean };
// On globalThis so a dev-mode hot reload keeps one cache (like the pool in lib/db.ts).
const store = globalThis as unknown as { __siteSettingsCache?: Cache };
function cache(): Cache {
  if (!store.__siteSettingsCache) store.__siteSettingsCache = { settings: DEFAULT_SETTINGS, at: 0, loading: null, warned: false };
  return store.__siteSettingsCache;
}

/** Forget the memory copy (tests; also used after a save so the next read is fresh). */
export function clearSiteSettingsCache(): void {
  store.__siteSettingsCache = undefined;
}

async function loadFromDatabase(): Promise<SiteSettings> {
  const rows = await query<{ settings: unknown }>("SELECT settings FROM site_settings WHERE id = 1");
  if (!rows[0]) return DEFAULT_SETTINGS;
  const raw = typeof rows[0].settings === "string" ? JSON.parse(rows[0].settings) : rows[0].settings;
  return clampSettings((raw ?? {}) as Record<keyof SiteSettings, unknown>).settings; // never trust what was stored
}

/**
 * The saved settings read straight from the database, bypassing (and refreshing) the memory copy. Used by the avatar
 * routes, which are the AUTHORITY on who may see a picture: switching the feature off must hide pictures at once, not
 * after the 60 s cache time. Falls back to the cached copy if the database cannot be read.
 */
export async function getFreshSiteSettings(): Promise<SiteSettings> {
  try {
    const settings = await loadFromDatabase();
    remember(settings);
    return settings;
  } catch (err) {
    console.error("[site-settings] fresh read failed, using the cached settings:", (err as Error).message);
    return getSiteSettings();
  }
}

/** The saved settings (cleaned). Hits the database at most once per SETTINGS_CACHE_MS; never throws. */
export async function getSiteSettings(): Promise<SiteSettings> {
  const c = cache();
  if (c.at > 0 && Date.now() - c.at < SETTINGS_CACHE_MS) return c.settings;
  if (c.loading) return c.loading; // many requests at once share one query
  c.loading = loadFromDatabase()
    .then((settings) => {
      c.settings = settings;
      c.warned = false;
      return settings;
    })
    .catch((err) => {
      // keep the last good settings (the defaults if there never were any) and try again after the cache time
      if (!c.warned) console.error("[site-settings] could not read the settings, using the last good ones:", (err as Error).message);
      c.warned = true;
      return c.settings;
    })
    .finally(() => {
      c.at = Date.now();
      c.loading = null;
    });
  return c.loading;
}

// --- the school photo (public/backgrounds/, made by scripts/prepare-backgrounds.mjs) ----------------------------------
let schoolPhotoChecked: boolean | null = null;

/** Whether both school-photo files exist. Checked ONCE per server start (logs one line when they are missing). */
export function schoolPhotoAvailable(): boolean {
  if (schoolPhotoChecked === null) {
    const dir = path.join(/*turbopackIgnore: true*/ process.cwd(), "public");
    schoolPhotoChecked = [SCHOOL_BACKGROUND.full, SCHOOL_BACKGROUND.small].every((p) => fs.existsSync(path.join(dir, p)));
    if (!schoolPhotoChecked) {
      console.log("[site-settings] the school photo (public/backgrounds/dombit-school*.webp) is missing, so the plain background is used. Run scripts/prepare-backgrounds.mjs to make it.");
    }
  }
  return schoolPhotoChecked;
}

/** For tests only: forget the result of the school-photo check. */
export function resetSchoolPhotoCheck(value: boolean | null = null): void {
  schoolPhotoChecked = value;
}

/** What the pages actually use: the saved settings, with "school" turned into "none" when the photo files are missing. */
export async function getEffectiveSiteSettings(): Promise<SiteSettings> {
  const s = await getSiteSettings();
  if (s.background === "school" && !schoolPhotoAvailable()) return { ...s, background: "none" };
  return s;
}

// --- saving ------------------------------------------------------------------------------------------------------------
type Db = { query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

async function currentInTransaction(client: Db): Promise<SiteSettings> {
  const { rows } = await client.query("SELECT settings FROM site_settings WHERE id = 1 FOR UPDATE");
  if (!rows[0]) return DEFAULT_SETTINGS;
  const raw = typeof rows[0].settings === "string" ? JSON.parse(rows[0].settings as string) : rows[0].settings;
  return clampSettings((raw ?? {}) as Record<keyof SiteSettings, unknown>).settings;
}

/** {field: {from, to}} for every field that changed (the version counter is left out). Plain values only, never bytes. */
export function changedFields(before: SiteSettings, after: SiteSettings): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(after) as (keyof SiteSettings)[]) {
    if (key === "version") continue;
    if (before[key] !== after[key]) out[key] = { from: before[key], to: after[key] };
  }
  return out;
}

async function writeSettings(client: Db, settings: SiteSettings, userId: number | null): Promise<void> {
  await client.query(
    `INSERT INTO site_settings (id, settings, updated_at, updated_by) VALUES (1, $1::jsonb, now(), $2)
     ON CONFLICT (id) DO UPDATE SET settings = EXCLUDED.settings, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [JSON.stringify(settings), userId],
  );
}

export type AuditAction = "save" | "reset" | "upload" | "avatar-add" | "avatar-remove" | "avatar-switches" | "role-logo";

/** One audit row (who, what, when). The summary holds plain values only, NEVER image bytes. Works on a client or the pool. */
export async function writeAudit(client: Db | null, userId: number | null, action: AuditAction, summary: Record<string, unknown>): Promise<void> {
  const text = "INSERT INTO site_settings_audit (changed_by, action, summary) VALUES ($1, $2, $3::jsonb)";
  const params = [userId, action, JSON.stringify(summary)];
  if (client) await client.query(text, params);
  else await query(text, params);
}

async function audit(client: Db, userId: number | null, action: "save" | "reset" | "upload", summary: Record<string, unknown>): Promise<void> {
  await client.query("INSERT INTO site_settings_audit (changed_by, action, summary) VALUES ($1, $2, $3::jsonb)", [userId, action, JSON.stringify(summary)]);
}

function remember(settings: SiteSettings): void {
  const c = cache();
  c.settings = settings;
  c.at = Date.now();
  c.warned = false;
}

/** An extra 'avatar-switches' audit row (old / new booleans) when either personal-picture switch changed. */
async function auditSwitches(client: Db, userId: number | null, before: SiteSettings, next: SiteSettings): Promise<void> {
  if (before.personalPicturesStudents === next.personalPicturesStudents && before.personalPicturesTeachers === next.personalPicturesTeachers) return;
  await writeAudit(client, userId, "avatar-switches", {
    students: { from: before.personalPicturesStudents, to: next.personalPicturesStudents },
    teachers: { from: before.personalPicturesTeachers, to: next.personalPicturesTeachers },
  });
}

/**
 * Clean and save new settings (the caller has already called requireAdmin()). Picture ids must point at a stored
 * picture of the right kind, otherwise they are dropped with a warning. Bumps `version`, writes an audit row with the
 * changed fields, and refreshes the memory copy.
 */
export async function saveSiteSettings(raw: unknown, userId: number | null): Promise<{ settings: SiteSettings; warnings: string[] }> {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<keyof SiteSettings, unknown>;
  const first = clampSettings(input);
  const warnings = [...first.warnings];
  const fixed: Record<string, unknown> = { ...first.settings };

  // the pictures must really exist (and be of the right kind)
  if (first.settings.backgroundImageId !== null) {
    const ok = await query("SELECT 1 FROM site_images WHERE id = $1 AND kind = 'background'", [first.settings.backgroundImageId]);
    if (ok.length === 0) {
      fixed.backgroundImageId = null;
      warnings.push("The chosen background picture was not found.");
    }
  }
  if (first.settings.logoImageId !== null) {
    const ok = await query("SELECT 1 FROM site_images WHERE id = $1 AND kind = 'logo'", [first.settings.logoImageId]);
    if (ok.length === 0) {
      fixed.logoImageId = null;
      warnings.push("The chosen logo was not found, so the original logo is used.");
    }
  }
  // the role logos must be pictures of the right kind too
  if (first.settings.studentLogoImageId !== null) {
    const ok = await query("SELECT 1 FROM site_images WHERE id = $1 AND kind = 'student_logo'", [first.settings.studentLogoImageId]);
    if (ok.length === 0) {
      fixed.studentLogoImageId = null;
      warnings.push("The chosen student logo was not found, so the built-in icon is used.");
    }
  }
  if (first.settings.teacherLogoImageId !== null) {
    const ok = await query("SELECT 1 FROM site_images WHERE id = $1 AND kind = 'teacher_logo'", [first.settings.teacherLogoImageId]);
    if (ok.length === 0) {
      fixed.teacherLogoImageId = null;
      warnings.push("The chosen teacher logo was not found, so the built-in icon is used.");
    }
  }
  const second = clampSettings(fixed as Record<keyof SiteSettings, unknown>); // e.g. "upload" without a picture -> "none"
  for (const w of second.warnings) if (!warnings.includes(w)) warnings.push(w);

  const saved = await withTransaction(async (client) => {
    const before = await currentInTransaction(client as unknown as Db);
    const next: SiteSettings = { ...second.settings, version: before.version + 1 };
    await writeSettings(client as unknown as Db, next, userId);
    await audit(client as unknown as Db, userId, "save", { changed: changedFields(before, next), version: next.version });
    await auditSwitches(client as unknown as Db, userId, before, next);
    return next;
  });
  remember(saved);
  return { settings: saved, warnings };
}

/**
 * Back to the built-in look (original logo, default background, built-in role icons, ...). This is a FULL reset to
 * DEFAULT_SETTINGS, so the two "let people add their own picture" switches go OFF too. Stored personal pictures are NOT
 * deleted (they stay in user_avatars); they are just not shown until the Main Admin switches the feature on again.
 * Bumps `version` and writes an audit row. */
export async function resetSiteSettings(userId: number | null): Promise<SiteSettings> {
  const saved = await withTransaction(async (client) => {
    const before = await currentInTransaction(client as unknown as Db);
    const next: SiteSettings = { ...DEFAULT_SETTINGS, version: before.version + 1 };
    await writeSettings(client as unknown as Db, next, userId);
    await audit(client as unknown as Db, userId, "reset", { changed: changedFields(before, next), version: next.version });
    await auditSwitches(client as unknown as Db, userId, before, next);
    return next;
  });
  remember(saved);
  return saved;
}

/** Audit row for an uploaded picture: kind, new id, size in pixels and bytes. NEVER the bytes themselves. */
export async function recordUploadAudit(
  userId: number | null,
  info: { kind: "background" | "logo"; imageId: number; width?: number; height?: number; bytes?: number },
): Promise<void> {
  const summary = {
    kind: info.kind === "logo" ? "logo" : "background",
    imageId: Number(info.imageId),
    ...(info.width ? { width: Number(info.width) } : {}),
    ...(info.height ? { height: Number(info.height) } : {}),
    ...(info.bytes ? { bytes: Number(info.bytes) } : {}),
  };
  await query("INSERT INTO site_settings_audit (changed_by, action, summary) VALUES ($1, 'upload', $2::jsonb)", [userId, JSON.stringify(summary)]);
}

export interface SiteSettingsAuditRow {
  id: number;
  changedAt: Date;
  action: AuditAction;
  changedByName: string | null;
  /** Who made the change (for their avatar on the personalize page); null when the account no longer exists. */
  changedById: number | null;
  changedByRole: "student" | "teacher" | "admin" | null;
  changedByAvatarVersion: number | string | null;
  summary: Record<string, unknown>;
}

/** The newest audit rows (for the personalize page). */
export async function getSiteSettingsAudit(limit = 20): Promise<SiteSettingsAuditRow[]> {
  const n = Math.min(100, Math.max(1, Math.floor(limit)));
  const rows = await query<{
    id: number; changed_at: Date; action: SiteSettingsAuditRow["action"]; name: string | null; summary: unknown;
    user_id: number | null; role: "student" | "teacher" | "admin" | null; avatar_version: number | string | null;
  }>(
    `SELECT a.id, a.changed_at, a.action, u.name, a.summary, u.id AS user_id, u.role, u.avatar_version
       FROM site_settings_audit a LEFT JOIN users u ON u.id = a.changed_by
      ORDER BY a.changed_at DESC, a.id DESC LIMIT $1`,
    [n],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    changedAt: new Date(r.changed_at),
    action: r.action,
    changedByName: r.name,
    changedById: r.user_id === null ? null : Number(r.user_id),
    changedByRole: r.role,
    changedByAvatarVersion: r.avatar_version,
    summary: (typeof r.summary === "string" ? JSON.parse(r.summary) : r.summary) as Record<string, unknown>,
  }));
}
