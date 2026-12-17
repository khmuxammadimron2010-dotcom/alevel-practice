// Avatars on an in-memory Postgres: saving / replacing / removing a personal picture, the switches, the rate limit, what
// is really stored (256x256 WebP, no metadata), the audit trail and the two picture routes with the REAL guards.
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { loginAs, logout, resetRequest, seedWorld, type World } from "./security/env";
import { GET as userRoute } from "@/app/api/avatars/user/[id]/route";
import { GET as roleRoute } from "@/app/api/avatars/role/[which]/route";
import { AvatarError, getAvatarBytes, removeAvatarAsAdmin, removeOwnAvatar, saveOwnAvatar, storeRoleLogo } from "@/lib/avatars";
import { DEFAULT_SETTINGS } from "@/lib/site-settings";
import { clearSiteSettingsCache, saveSiteSettings } from "@/lib/site-settings-server";

let w: World;
let teacherId: number;
let teacher2Id: number;

const photo = (kind: "jpeg" | "png" | "webp" | "gif" = "jpeg", width = 300, height = 200) => {
  const img = sharp({ create: { width, height, channels: 3, background: { r: 98, g: 54, b: 151 } } });
  return kind === "jpeg" ? img.jpeg().toBuffer() : kind === "png" ? img.png().toBuffer() : kind === "webp" ? img.webp().toBuffer() : img.gif().toBuffer();
};
const setSwitches = (students: boolean, teachers: boolean) =>
  saveSiteSettings({ ...DEFAULT_SETTINGS, personalPicturesStudents: students, personalPicturesTeachers: teachers }, w.adminId);
const viewerOf = (id: number, role: "student" | "teacher" | "admin") => ({ id, role });
const get = (route: "user" | "role", arg: string | number, q = "") =>
  route === "user"
    ? userRoute(new Request(`http://localhost/api/avatars/user/${arg}${q}`), { params: Promise.resolve({ id: String(arg) }) })
    : roleRoute(new Request(`http://localhost/api/avatars/role/${arg}${q}`), { params: Promise.resolve({ which: String(arg) }) });

beforeAll(async () => {
  w = await seedWorld();
  const user = async (email: string, role: string) =>
    (await w.rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ($1, $2, 'x', $3, 'approved') RETURNING id", [email, email.split("@")[0], role]))[0].id as number;
  teacherId = await user("terry@redteam.test", "teacher");
  teacher2Id = await user("tina@redteam.test", "teacher");
}, 60_000);

beforeEach(async () => {
  resetRequest();
  await w.rows("DELETE FROM user_avatars");
  await w.rows("UPDATE users SET avatar_version = NULL");
  await w.rows("DELETE FROM site_settings_audit");
  await w.rows("DELETE FROM login_attempts");
  await w.rows("DELETE FROM site_settings");
  await w.rows("DELETE FROM site_images");
  clearSiteSettingsCache();
});

describe("saving, replacing and removing a personal picture", () => {
  it("is refused while the switch for the role is off", async () => {
    await expect(saveOwnAvatar(viewerOf(w.alice, "student"), await photo())).rejects.toThrow(AvatarError);
    expect(await getAvatarBytes(w.alice)).toBeNull();
  });

  it("stores ONLY a 256x256 WebP, replaces it, sets avatar_version, and removes it", async () => {
    await setSwitches(true, true);
    const original = await photo("jpeg", 400, 300);
    await saveOwnAvatar(viewerOf(w.alice, "student"), original);
    const stored = (await getAvatarBytes(w.alice))!;
    const meta = await sharp(stored).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["webp", 256, 256]);
    expect(stored.equals(original)).toBe(false);
    const v1 = Number((await w.rows("SELECT avatar_version FROM users WHERE id = $1", [w.alice]))[0].avatar_version);
    expect(v1).toBeGreaterThan(0);

    await new Promise((r) => setTimeout(r, 5));
    await saveOwnAvatar(viewerOf(w.alice, "student"), await photo("png"));
    expect((await w.rows("SELECT count(*)::int AS n FROM user_avatars WHERE user_id = $1", [w.alice]))[0].n).toBe(1);
    expect(Number((await w.rows("SELECT avatar_version FROM users WHERE id = $1", [w.alice]))[0].avatar_version)).toBeGreaterThan(v1);

    await removeOwnAvatar(viewerOf(w.alice, "student"));
    expect(await getAvatarBytes(w.alice)).toBeNull();
    expect((await w.rows("SELECT avatar_version FROM users WHERE id = $1", [w.alice]))[0].avatar_version).toBeNull();
  });

  it("the admin may store their own picture even with every switch off", async () => {
    await setSwitches(false, false);
    await saveOwnAvatar(viewerOf(w.adminId, "admin"), await photo());
    expect(await getAvatarBytes(w.adminId)).not.toBeNull();
  });

  it("strips EXIF / GPS metadata from what is stored", async () => {
    await setSwitches(true, true);
    const withExif = await sharp({ create: { width: 200, height: 200, channels: 3, background: { r: 10, g: 200, b: 30 } } })
      .jpeg()
      .withExif({ IFD0: { Copyright: "SECRET-COPYRIGHT-XYZ", ImageDescription: "SECRET-GPS-HOME" } })
      .toBuffer();
    expect(withExif.toString("latin1")).toContain("SECRET-GPS-HOME"); // the input really has it
    await saveOwnAvatar(viewerOf(w.alice, "student"), withExif);
    const stored = (await getAvatarBytes(w.alice))!;
    expect(stored.toString("latin1")).not.toContain("SECRET");
    const meta = await sharp(stored).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
  });

  it("refuses oversized, SVG, GIF, HTML-renamed, empty and corrupt files, storing nothing", async () => {
    await setSwitches(true, true);
    const u = viewerOf(w.alice, "student");
    const big = Buffer.concat([await photo("jpeg"), Buffer.alloc(1024 * 1024 + 1)]);
    const bad: [string, Buffer][] = [
      ["too big", big],
      ["svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
      ["gif", await photo("gif")],
      ["html", Buffer.from("<html><body>hi</body></html>")],
      ["empty", Buffer.alloc(0)],
      ["corrupt jpeg", Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50, 7)])],
    ];
    for (const [name, bytes] of bad) await expect(saveOwnAvatar(u, bytes), name).rejects.toThrow(AvatarError);
    expect(await getAvatarBytes(w.alice)).toBeNull();
  });

  it("allows 10 uploads an hour per user, then refuses (other users unaffected)", async () => {
    await setSwitches(true, true);
    const img = await photo();
    for (let i = 0; i < 10; i++) await saveOwnAvatar(viewerOf(w.alice, "student"), img);
    await expect(saveOwnAvatar(viewerOf(w.alice, "student"), img)).rejects.toThrow(/too many/i);
    await expect(saveOwnAvatar(viewerOf(w.bob, "student"), img)).resolves.toBeUndefined();
  });

  it("the Main Admin removes anyone's picture; both removals are audited without bytes", async () => {
    await setSwitches(true, true);
    await saveOwnAvatar(viewerOf(w.bob, "student"), await photo());
    await removeAvatarAsAdmin(w.adminId, w.bob);
    expect(await getAvatarBytes(w.bob)).toBeNull();
    await expect(removeAvatarAsAdmin(w.adminId, 999999)).rejects.toThrow(AvatarError);
    await saveOwnAvatar(viewerOf(w.alice, "student"), await photo());
    await removeOwnAvatar(viewerOf(w.alice, "student"));
    const audit = await w.rows("SELECT action, changed_by, summary::text AS s FROM site_settings_audit WHERE action LIKE 'avatar-%' ORDER BY id");
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["avatar-add", "avatar-remove", "avatar-switches"]));
    expect(JSON.stringify(audit)).not.toMatch(/RIFF|WEBP/);
    const adminRemoval = audit.find((a) => a.action === "avatar-remove" && a.changed_by === w.adminId)!;
    expect(JSON.parse(adminRemoval.s as string)).toMatchObject({ userId: w.bob, by: "admin" });
  });

  it("changing the switches writes an avatar-switches audit row with old and new values", async () => {
    await setSwitches(true, false);
    const rows = await w.rows("SELECT summary FROM site_settings_audit WHERE action = 'avatar-switches'");
    expect(rows).toHaveLength(1);
    expect(rows[0].summary).toMatchObject({ students: { from: false, to: true }, teachers: { from: false, to: false } });
  });

  it("deleting the user deletes the picture", async () => {
    await setSwitches(true, true);
    const id = (await w.rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('tmp@redteam.test', 'Tmp', 'x', 'student', $1) RETURNING id", [w.classA]))[0].id as number;
    await saveOwnAvatar(viewerOf(id, "student"), await photo());
    await w.rows("DELETE FROM users WHERE id = $1", [id]);
    expect((await w.rows("SELECT count(*)::int AS n FROM user_avatars WHERE user_id = $1", [id]))[0].n).toBe(0);
  });
});

describe("role logos and settings", () => {
  it("storeRoleLogo stores a 256x256 WebP of the right kind and saveSiteSettings keeps the id only when the kind matches", async () => {
    const sid = await storeRoleLogo("student", await photo("png", 500, 300), w.adminId);
    const tid = await storeRoleLogo("teacher", await photo(), w.adminId);
    const row = (await w.rows("SELECT kind, mime, width, height FROM site_images WHERE id = $1", [sid]))[0];
    expect(row).toMatchObject({ kind: "student_logo", mime: "image/webp", width: 256, height: 256 });
    const ok = await saveSiteSettings({ ...DEFAULT_SETTINGS, studentLogo: "upload", studentLogoImageId: sid, teacherLogo: "upload", teacherLogoImageId: tid }, w.adminId);
    expect(ok.settings).toMatchObject({ studentLogo: "upload", studentLogoImageId: sid, teacherLogo: "upload", teacherLogoImageId: tid });
    // wrong kind (the teacher logo used as the student logo) and a made-up id are dropped
    const wrong = await saveSiteSettings({ ...DEFAULT_SETTINGS, studentLogo: "upload", studentLogoImageId: tid, teacherLogo: "upload", teacherLogoImageId: 424242 }, w.adminId);
    expect(wrong.settings).toMatchObject({ studentLogo: "icon-1", studentLogoImageId: null, teacherLogo: "icon-1", teacherLogoImageId: null });
    const audit = await w.rows("SELECT summary::text AS s FROM site_settings_audit WHERE action = 'role-logo'");
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toMatch(/RIFF/);
  });

  it("refuses a non-image role logo", async () => {
    await expect(storeRoleLogo("student", Buffer.from("<svg/>"), w.adminId)).rejects.toThrow(AvatarError);
  });
});

describe("the picture routes", () => {
  it("a logged-out visitor gets nothing", async () => {
    await setSwitches(true, true);
    await saveOwnAvatar(viewerOf(w.alice, "student"), await photo());
    logout();
    expect([401, 404]).toContain((await get("user", w.alice)).status);
    expect([401, 404]).toContain((await get("role", "student")).status);
  });

  it("own picture yes; another student's never; a teacher and the admin yes; headers are right", async () => {
    await setSwitches(true, true);
    await saveOwnAvatar(viewerOf(w.alice, "student"), await photo());
    loginAs(w.alice);
    const own = await get("user", w.alice, "?v=123");
    expect(own.status).toBe(200);
    expect(own.headers.get("content-type")).toBe("image/webp");
    expect(own.headers.get("x-content-type-options")).toBe("nosniff");
    expect(own.headers.get("content-disposition")).toBe("inline");
    expect(own.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(own.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect((await get("user", w.alice)).headers.get("cache-control")).toBe("private, max-age=300");
    const body = Buffer.from(await own.arrayBuffer());
    expect((await sharp(body).metadata()).width).toBe(256);

    loginAs(w.bob);
    expect((await get("user", w.alice)).status).toBe(404);
    loginAs(teacherId);
    expect((await get("user", w.alice)).status).toBe(200);
    loginAs(w.adminId);
    expect((await get("user", w.alice)).status).toBe(200);
  });

  it("a student cannot fetch a teacher's picture; a teacher can fetch another teacher's", async () => {
    await setSwitches(true, true);
    await saveOwnAvatar(viewerOf(teacherId, "teacher"), await photo());
    loginAs(w.alice);
    expect((await get("user", teacherId)).status).toBe(404);
    loginAs(teacher2Id);
    expect((await get("user", teacherId)).status).toBe(200);
  });

  it("looks the same for a missing user, a user with no picture, the admin, and bad ids (404)", async () => {
    await setSwitches(true, true);
    loginAs(w.adminId);
    for (const id of ["999999", String(w.bob), String(w.adminId), "abc", "-1", "0", "1e3", "12345678901234567890"]) {
      expect((await get("user", id)).status, id).toBe(404);
    }
    loginAs(w.alice);
    expect((await get("user", "999999")).status).toBe(404);
  });

  it("switching the feature off hides pictures IMMEDIATELY (the route reads the database, not the cache)", async () => {
    await setSwitches(true, true);
    await saveOwnAvatar(viewerOf(w.alice, "student"), await photo());
    loginAs(w.alice);
    expect((await get("user", w.alice)).status).toBe(200);
    // flip the switch behind the memory cache's back (as if another process did it)
    const row = (await w.rows("SELECT settings FROM site_settings WHERE id = 1"))[0].settings as Record<string, unknown>;
    await w.rows("UPDATE site_settings SET settings = $1::jsonb WHERE id = 1", [JSON.stringify({ ...row, personalPicturesStudents: false })]);
    expect((await get("user", w.alice)).status).toBe(404);
    loginAs(w.adminId);
    expect((await get("user", w.alice)).status).toBe(404);
    // the bytes were kept
    expect(await getAvatarBytes(w.alice)).not.toBeNull();
  });

  it("a user who must change their password gets nothing", async () => {
    await setSwitches(true, true);
    await saveOwnAvatar(viewerOf(w.alice, "student"), await photo());
    await w.rows("UPDATE users SET must_change_password = true WHERE id = $1", [w.alice]);
    loginAs(w.alice);
    expect((await get("user", w.alice)).status).toBeGreaterThanOrEqual(401);
    await w.rows("UPDATE users SET must_change_password = false WHERE id = $1", [w.alice]);
  });

  it("the role logo route serves an uploaded logo to logged-in users only, 404 for built-in icons and bad roles", async () => {
    const sid = await storeRoleLogo("student", await photo("png"), w.adminId);
    await saveSiteSettings({ ...DEFAULT_SETTINGS, studentLogo: "upload", studentLogoImageId: sid }, w.adminId);
    loginAs(w.alice);
    const r = await get("role", "student", `?v=${sid}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/webp");
    expect(r.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect((await get("role", "teacher")).status).toBe(404); // built-in icon
    expect((await get("role", "admin")).status).toBe(404);
    expect((await get("role", "../x")).status).toBe(404);
    logout();
    expect([401, 404]).toContain((await get("role", "student")).status);
  });
});
