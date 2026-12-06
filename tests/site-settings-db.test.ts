// "Personalize your website": saving, resetting, the audit trail, the memory cache and the public picture route,
// on the in-memory Postgres built from the real migrations (never the real database).
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

// The real query code against PGlite, with query() wrapped in a spy so the test can count database round trips.
vi.mock("@/lib/db", async () => {
  const mod = await (await import("./helpers/pglite")).createMemoryDbModule();
  return { ...mod, query: vi.fn(mod.query) };
});

import * as db from "@/lib/db";
import { memoryDb } from "./helpers/pglite";
import { DEFAULT_SETTINGS, minVeil, settingsCss } from "@/lib/site-settings";
import {
  SETTINGS_CACHE_MS,
  clearSiteSettingsCache,
  getEffectiveSiteSettings,
  getSiteSettings,
  getSiteSettingsAudit,
  recordUploadAudit,
  resetSchoolPhotoCheck,
  resetSiteSettings,
  saveSiteSettings,
} from "@/lib/site-settings-server";
import { getSiteImage, storeSiteImage } from "@/lib/site-images";
import { GET as imageRoute } from "@/app/api/site-images/[id]/route";

const queryMock = db.query as unknown as Mock;
let run: Awaited<ReturnType<typeof memoryDb>>["run"];
let adminId: number;

const png = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 98, g: 54, b: 151, alpha: 1 } } }).png().toBuffer();

beforeAll(async () => {
  run = (await memoryDb()).run;
  adminId = (await run("INSERT INTO users (email, name, password_hash, role) VALUES ('hakimov@test.invalid', 'Hakimov', 'x', 'admin') RETURNING id")).rows[0].id as number;
});

beforeEach(async () => {
  await run("DELETE FROM site_settings_audit");
  await run("DELETE FROM site_settings");
  clearSiteSettingsCache();
  queryMock.mockClear();
  vi.useRealTimers();
});

describe("reading the settings", () => {
  it("no row yet = the built-in defaults", async () => {
    expect(await getSiteSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it("is kept in memory: 50 page views make ONE database query, then it is refreshed after the cache time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let i = 0; i < 50; i++) await getSiteSettings();
    expect(queryMock).toHaveBeenCalledTimes(1);
    await Promise.all(Array.from({ length: 20 }, () => getEffectiveSiteSettings()));
    expect(queryMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + SETTINGS_CACHE_MS + 1);
    await getSiteSettings();
    expect(queryMock).toHaveBeenCalledTimes(2);
  });

  it("many requests at the same moment share one query", async () => {
    await Promise.all(Array.from({ length: 30 }, () => getSiteSettings()));
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("a database failure keeps the last good settings (no crash)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await saveSiteSettings({ ...DEFAULT_SETTINGS, accent: "plum" }, adminId);
    vi.setSystemTime(Date.now() + SETTINGS_CACHE_MS + 1);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    queryMock.mockRejectedValueOnce(new Error("connection lost"));
    expect((await getSiteSettings()).accent).toBe("plum");
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it("a bad row in the database is cleaned on the way out", async () => {
    await run("INSERT INTO site_settings (id, settings) VALUES (1, $1::jsonb)", [JSON.stringify({ background: "school", veil: 3, accent: "x", schoolName: "  ", blur: 500 })]);
    const s = await getSiteSettings();
    expect(s.veil).toBe(minVeil("school"));
    expect(s.accent).toBe("logo");
    expect(s.schoolName).toBe(DEFAULT_SETTINGS.schoolName);
    expect(s.blur).toBe(12);
  });

  it("without the school photo files the pages use the plain background (checked once, one log line)", async () => {
    const present = ["dombit-school.webp", "dombit-school-small.webp"].every((f) => fs.existsSync(path.join(__dirname, "..", "public", "backgrounds", f)));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    resetSchoolPhotoCheck();
    expect((await getSiteSettings()).background).toBe("school");
    expect((await getEffectiveSiteSettings()).background).toBe(present ? "school" : "none");
    await getEffectiveSiteSettings();
    expect(log).toHaveBeenCalledTimes(present ? 0 : 1); // one line, once
    resetSchoolPhotoCheck(false);
    expect((await getEffectiveSiteSettings()).background).toBe("none");
    resetSchoolPhotoCheck(true);
    expect((await getEffectiveSiteSettings()).background).toBe("school");
    resetSchoolPhotoCheck();
    log.mockRestore();
  });
});

describe("saving and resetting", () => {
  it("save cleans the input, bumps the version, writes ONE audit row with the changed fields, and the cache is fresh at once", async () => {
    await getSiteSettings(); // cache the defaults
    const { settings, warnings } = await saveSiteSettings({ ...DEFAULT_SETTINGS, accent: "indigo", schoolName: "  New Name\u0000 ", veil: 1, version: 999 }, adminId);
    expect(settings).toMatchObject({ accent: "indigo", schoolName: "New Name", veil: minVeil("school"), version: 1 });
    expect(warnings.join(" ")).toMatch(/raised/);
    queryMock.mockClear();
    expect(await getSiteSettings()).toEqual(settings); // the new values, without asking the database
    expect(queryMock).not.toHaveBeenCalled();

    const row = (await run("SELECT settings, updated_by FROM site_settings WHERE id = 1")).rows[0];
    expect(row.updated_by).toBe(adminId);
    expect((row.settings as { accent: string }).accent).toBe("indigo");
    const audit = (await run("SELECT changed_by, action, summary FROM site_settings_audit")).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ changed_by: adminId, action: "save" });
    const changed = (audit[0].summary as { changed: Record<string, unknown> }).changed;
    expect(Object.keys(changed).sort()).toEqual(["accent", "schoolName", "veil"]);
    expect(changed.accent).toEqual({ from: "logo", to: "indigo" });

    const second = await saveSiteSettings({ ...settings, shadows: "none" }, adminId);
    expect(second.settings.version).toBe(2);
    expect(settingsCss(second.settings)).toContain("--shadow-sm:none");
  });

  it("picture ids must point at a stored picture of the right kind", async () => {
    const bg = await storeSiteImage("background", await png(400, 300), adminId);
    const logo = await storeSiteImage("logo", await png(100, 100), adminId);
    const ok = await saveSiteSettings({ ...DEFAULT_SETTINGS, background: "upload", backgroundImageId: bg, logoImageId: logo, veil: 95 }, adminId);
    expect(ok.settings).toMatchObject({ background: "upload", backgroundImageId: bg, logoImageId: logo });
    expect(ok.warnings).toEqual([]);
    const swapped = await saveSiteSettings({ ...DEFAULT_SETTINGS, background: "upload", backgroundImageId: logo, logoImageId: bg }, adminId);
    expect(swapped.settings).toMatchObject({ background: "none", backgroundImageId: null, logoImageId: null });
    expect(swapped.warnings.length).toBeGreaterThanOrEqual(2);
    const missing = await saveSiteSettings({ ...DEFAULT_SETTINGS, logoImageId: 99999 }, adminId);
    expect(missing.settings.logoImageId).toBeNull();
  });

  it("reset goes back to the defaults (original logo), keeps counting versions and is audited", async () => {
    const logo = await storeSiteImage("logo", await png(64, 64), adminId);
    await saveSiteSettings({ ...DEFAULT_SETTINGS, logoImageId: logo, accent: "deep", animations: "off" }, adminId);
    const after = await resetSiteSettings(adminId);
    expect(after).toEqual({ ...DEFAULT_SETTINGS, version: 2 });
    expect(await getSiteSettings()).toEqual(after);
    const rows = await getSiteSettingsAudit();
    expect(rows.map((r) => r.action)).toEqual(["reset", "save"]);
    expect(rows[0].changedByName).toBe("Hakimov");
    expect(Object.keys((rows[0].summary as { changed: object }).changed).sort()).toEqual(["accent", "animations", "logoImageId"]);
  });

  it("audit rows never hold image bytes (uploads record only kind, id and sizes)", async () => {
    const bytes = await png(500, 400);
    const id = await storeSiteImage("background", bytes, adminId);
    await recordUploadAudit(adminId, { kind: "background", imageId: id, width: 500, height: 400, bytes: bytes.length });
    await saveSiteSettings({ ...DEFAULT_SETTINGS, background: "upload", backgroundImageId: id, veil: 95 }, adminId);
    const rows = (await run("SELECT action, summary::text AS s, pg_column_size(summary) AS size FROM site_settings_audit ORDER BY id")).rows;
    expect(rows.map((r) => r.action)).toEqual(["upload", "save"]);
    expect(JSON.parse(rows[0].s as string)).toEqual({ kind: "background", imageId: id, width: 500, height: 400, bytes: bytes.length });
    for (const r of rows) {
      expect(Number(r.size)).toBeLessThan(1000);
      expect(r.s as string).not.toMatch(/PNG|RIFF|WEBP|base64|\\\\x/);
    }
    const cols = (await run("SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'site_settings_audit'")).rows;
    expect(cols.some((c) => c.data_type === "bytea")).toBe(false);
  });

  it("the settings table can only ever hold one row", async () => {
    await saveSiteSettings(DEFAULT_SETTINGS, adminId);
    await expect(run("INSERT INTO site_settings (id, settings) VALUES (2, '{}'::jsonb)")).rejects.toThrow();
  });
});

describe("stored pictures and the public picture route", () => {
  it("stores re-encoded bytes with their sizes and hash", async () => {
    const id = await storeSiteImage("background", await png(2500, 1000), adminId);
    const row = (await run("SELECT kind, mime, width, height, full_bytes, small_bytes, sha256, created_by, length(full_data) AS fl, length(small_data) AS sl FROM site_images WHERE id = $1", [id])).rows[0];
    expect(row).toMatchObject({ kind: "background", mime: "image/webp", width: 1920, created_by: adminId });
    expect(row.full_bytes).toBe(row.fl);
    expect(row.small_bytes).toBe(row.sl);
    expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("GET /api/site-images/<id> serves the picture with safe headers; ?v= makes it cacheable for a year", async () => {
    const id = await storeSiteImage("background", await png(1000, 500), adminId);
    const full = await imageRoute(new Request(`http://localhost/api/site-images/${id}?size=full&v=${id}`), { params: Promise.resolve({ id: String(id) }) });
    expect(full.status).toBe(200);
    expect(full.headers.get("Content-Type")).toBe("image/webp");
    expect(full.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(full.headers.get("Content-Disposition")).toBe("inline");
    expect(full.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
    expect(full.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    const fullBytes = Buffer.from(await full.arrayBuffer());
    expect((await sharp(fullBytes).metadata()).width).toBe(1000);

    const small = await imageRoute(new Request(`http://localhost/api/site-images/${id}?size=small`), { params: Promise.resolve({ id: String(id) }) });
    expect(small.headers.get("Cache-Control")).not.toMatch(/immutable/);
    expect((await sharp(Buffer.from(await small.arrayBuffer())).metadata()).width).toBe(800);

    const logo = await storeSiteImage("logo", await png(64, 64), adminId);
    const logoRes = await imageRoute(new Request(`http://localhost/api/site-images/${logo}?size=small&v=1`), { params: Promise.resolve({ id: String(logo) }) });
    expect(logoRes.headers.get("Content-Type")).toBe("image/png"); // a logo has no small copy: the full one is served
    expect((await getSiteImage(logo, "small"))?.mime).toBe("image/png");
  });

  it("unknown or malformed ids are 404", async () => {
    for (const bad of ["0", "-1", "abc", "1.5", "99999", "1;select", "%00", "12345678901"]) {
      const res = await imageRoute(new Request(`http://localhost/api/site-images/${encodeURIComponent(bad)}`), { params: Promise.resolve({ id: bad }) });
      expect(res.status, bad).toBe(404);
    }
  });
});
