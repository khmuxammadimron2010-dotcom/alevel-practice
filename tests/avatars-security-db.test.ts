// Student / teacher logos (avatars): the SECURITY and PRIVACY requirements in one place, on a throw-away in-memory Postgres
// with the REAL guards, routes, actions and pages (only cookies / redirect are faked, see tests/security/env.ts).
// Complements avatars-pure / avatars-db / profile-db: this file adds the cross-checks (every action x every kind of visitor,
// bytes really stored, the public site-images route, audit rows, switches, reset, rendered markup, source scans).
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { flattenKeys, loginAs, logout, outcome, resetRequest, seedWorld, SECRET_PATTERN, type World } from "./security/env";
import * as personalizeActions from "@/app/actions/personalize";
import * as avatarActions from "@/app/actions/avatars";
import PersonalizePage from "@/app/admin/personalize/page";
import ProfilePage from "@/app/profile/page";
import PrivacyPage from "@/app/privacy/page";
import DashboardPage from "@/app/dashboard/page";
import HistoryPage from "@/app/history/page";
import StudentsPage from "@/app/admin/students/page";
import RootLayout from "@/app/layout";
import { POST as avatarPost } from "@/app/profile/avatar/route";
import { POST as uploadPost } from "@/app/admin/personalize/upload/route";
import { GET as userRoute } from "@/app/api/avatars/user/[id]/route";
import { GET as roleRoute } from "@/app/api/avatars/role/[which]/route";
import { GET as siteImageRoute } from "@/app/api/site-images/[id]/route";
import { getAvatarBytes, storeRoleLogo } from "@/lib/avatars";
import { DEFAULT_SETTINGS } from "@/lib/site-settings";
import { clearSiteSettingsCache, getFreshSiteSettings, resetSiteSettings, saveSiteSettings } from "@/lib/site-settings-server";
import { storeSiteImage } from "@/lib/site-images";

let w: World;
let teacherId: number;
let teacher2Id: number;
let pendingId: number;

// --- helpers --------------------------------------------------------------------------------------------------------
const MARKER = "SECRET-GPS-HOME-9f3b";
const jpegWithExif = () =>
  sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 98, g: 54, b: 151 } } })
    .jpeg()
    .withExif({ IFD0: { Copyright: MARKER, ImageDescription: MARKER } })
    .toBuffer();
const png = (width = 90, height = 60) => sharp({ create: { width, height, channels: 3, background: { r: 98, g: 54, b: 151 } } }).png().toBuffer();
const gif = () => sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 1, g: 2, b: 3 } } }).gif().toBuffer();
/** A REAL, valid PNG of random noise that is over 1 MB. */
const noisePng = () => {
  const raw = Buffer.alloc(900 * 900 * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24;
  return sharp(raw, { raw: { width: 900, height: 900, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
};

const setSwitches = (students: boolean, teachers: boolean) =>
  saveSiteSettings({ ...DEFAULT_SETTINGS, personalPicturesStudents: students, personalPicturesTeachers: teachers }, w.adminId);

/** POST to the personal-picture route, as the profile form does. */
function postPicture(bytes: Uint8Array | Buffer, name = "me.png") {
  const f = new FormData();
  f.append("file", new File([bytes as BlobPart], name));
  return avatarPost(new Request("http://localhost/profile/avatar", { method: "POST", body: f }));
}
/** POST to the admin upload route. */
function postRoleLogo(kind: string, bytes: Uint8Array | Buffer, name = "logo.png") {
  const f = new FormData();
  f.append("kind", kind);
  f.append("file", new File([bytes as BlobPart], name));
  return uploadPost(new Request(`http://localhost/admin/personalize/upload?kind=${kind}`, { method: "POST", body: f }));
}
const userGet = (id: string | number, q = "") => userRoute(new Request(`http://localhost/api/avatars/user/${id}${q}`), { params: Promise.resolve({ id: String(id) }) });
const roleGet = (which: string, q = "") => roleRoute(new Request(`http://localhost/api/avatars/role/${which}${q}`), { params: Promise.resolve({ which }) });
const siteGet = (id: number, q = "") => siteImageRoute(new Request(`http://localhost/api/site-images/${id}${q}`), { params: Promise.resolve({ id: String(id) }) });

const count = async (sql: string) => Number((await w.rows(sql))[0].n);
const avatarsStored = () => count("SELECT count(*)::int AS n FROM user_avatars");
const imagesStored = (kind: string) => count(`SELECT count(*)::int AS n FROM site_images WHERE kind = '${kind}'`);
const auditCount = () => count("SELECT count(*)::int AS n FROM site_settings_audit");

/** Give somebody a stored picture through the real route (switches must be on). */
async function givePicture(userId: number, bytes?: Buffer) {
  resetRequest();
  loginAs(userId);
  const res = await postPicture(bytes ?? (await png()));
  expect(res.status).toBe(200);
  resetRequest();
}

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
};
const saveForm = (over: Record<string, string> = {}) =>
  form({
    background: "gradient-dawn", veil: "93", blur: "4", accent: "logo", schoolName: "Dombit International School", welcomeLine: "Hi",
    defaultTheme: "light", animations: "normal", corners: "rounded", shadows: "soft", logo: "original",
    studentLogo: "icon-1", teacherLogo: "icon-1", ...over,
  });

/**
 * A tiny server renderer, enough for markup checks: it runs server components (also async ones), skips client components
 * that need React hooks (it renders their children instead) and writes elements as HTML text with their attributes.
 */
async function html(node: unknown): Promise<string> {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return (await Promise.all(node.map(html))).join("");
  if (typeof node !== "object" || !("props" in node)) return "";
  const { type, props } = node as { type: unknown; props: Record<string, unknown> };
  if (typeof type === "string") {
    const attrs = Object.entries(props ?? {})
      .filter(([k, v]) => k !== "children" && k !== "dangerouslySetInnerHTML" && v !== undefined && v !== null && v !== false && typeof v !== "function" && typeof v !== "object")
      .map(([k, v]) => ` ${k === "className" ? "class" : k}="${String(v)}"`)
      .join("");
    return `<${type}${attrs}>${await html(props?.children)}</${type}>`;
  }
  const asLink = async () => (props?.href ? `<a href="${String(props.href)}">${await html(props?.children)}</a>` : html(props?.children));
  const render = typeof type === "function" ? type : (type as { render?: unknown })?.render;
  if (typeof render === "function") {
    try {
      return await html(await (render as (p: unknown, r?: unknown) => unknown)(props, null));
    } catch {
      return asLink(); // a client component (hooks): show its children only
    }
  }
  return asLink();
}
const imgTags = (markup: string) => markup.match(/<img[^>]*class="avatar-img"[^>]*>/g) ?? [];
const layoutHtml = async () => html(await RootLayout({ children: null }));

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const read = (f: string) => fs.readFileSync(f, "utf8");

// --- setup ----------------------------------------------------------------------------------------------------------
beforeAll(async () => {
  w = await seedWorld();
  const user = async (email: string, role: string, status: string) =>
    (await w.rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ($1, $2, 'not-a-real-hash', $3, $4) RETURNING id", [email, email.split("@")[0], role, status]))[0].id as number;
  teacherId = await user("terry@redteam.test", "teacher", "approved");
  teacher2Id = await user("tina@redteam.test", "teacher", "approved");
  pendingId = await user("pat@redteam.test", "teacher", "pending");
}, 60_000);

beforeEach(async () => {
  resetRequest();
  await w.rows("DELETE FROM login_attempts");
  await w.rows("DELETE FROM user_avatars");
  await w.rows("UPDATE users SET avatar_version = NULL, must_change_password = false");
  await w.rows("DELETE FROM site_settings_audit");
  await w.rows("DELETE FROM site_settings");
  await w.rows("DELETE FROM site_images");
  clearSiteSettingsCache();
  await setSwitches(true, true);
  await w.rows("DELETE FROM site_settings_audit");
});

// ---------------------------------------------------------------------------------------------------------------------
describe("A. only the Main Admin may change role logos and the switches", () => {
  const visitors: [string, () => void][] = [
    ["a logged-out visitor", () => logout()],
    ["a student", () => loginAs(w.alice)],
    ["an approved teacher", () => loginAs(teacherId)],
    ["a pending teacher", () => loginAs(pendingId)],
  ];

  it("exports exactly the actions we sweep below (a new exported action must be added here)", () => {
    expect(Object.keys(personalizeActions).sort()).toEqual(["resetPersonalizeAction", "savePersonalizeAction"]);
    expect(Object.keys(avatarActions).sort()).toEqual(["removeAvatarAdminAction"]);
  });

  for (const [who, become] of visitors) {
    it(`${who}: the page, every upload kind and every exported action are refused, and nothing changes`, async () => {
      await givePicture(w.bob);
      const before = await getFreshSiteSettings();
      const audits = await auditCount();
      resetRequest();
      become();

      expect((await outcome(() => PersonalizePage())).kind).not.toBe("ok");
      for (const kind of ["student_logo", "teacher_logo", "background", "logo"]) {
        resetRequest();
        become();
        expect((await outcome(async () => postRoleLogo(kind, await png()))).kind, `upload ${kind}`).not.toBe("ok");
      }
      for (const [name, fn] of Object.entries({ ...personalizeActions, ...avatarActions })) {
        resetRequest();
        become();
        const fd = saveForm({ personalMaster: "on", personalStudents: "off", studentLogo: "icon-3", user_id: String(w.bob) });
        const r = await outcome(async () => (fn as (a: unknown, b: unknown) => Promise<unknown>)(fd, fd));
        expect(r.kind, name).not.toBe("ok");
      }

      expect(await getFreshSiteSettings()).toEqual(before);
      expect(await imagesStored("student_logo")).toBe(0);
      expect(await imagesStored("teacher_logo")).toBe(0);
      expect(await auditCount()).toBe(audits);
      expect(await getAvatarBytes(w.bob)).not.toBeNull(); // Bob's picture was not removed
    });
  }

  it("the Main Admin can (control for the sweep above)", async () => {
    loginAs(w.adminId);
    const res = await postRoleLogo("student_logo", await png());
    expect(res.status).toBe(200);
    expect(await imagesStored("student_logo")).toBe(1);
    expect((await personalizeActions.savePersonalizeAction({}, saveForm({ personalMaster: "on", personalStudents: "on" }))).error).toBeUndefined();
    expect((await getFreshSiteSettings()).personalPicturesStudents).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("B. bad files are refused and nothing is saved (role logos AND personal pictures)", () => {
  const bad = async (): Promise<[string, Buffer, string][]> => [
    ["HTML renamed .jpg", Buffer.from("<html><script>alert(1)</script></html>"), "x.jpg"],
    ["SVG renamed .png", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), "x.png"],
    ["GIF renamed .jpg", await gif(), "x.jpg"],
    ["plain text", Buffer.from("just some text"), "x.png"],
    ["corrupt JPEG", Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 7)]), "x.jpg"],
    ["valid PNG over 1 MB", await noisePng(), "big.png"],
    ["PNG with 1 MB of junk added", Buffer.concat([await png(), Buffer.alloc(1024 * 1024 + 5)]), "big.png"],
  ];

  it("role logos (student_logo and teacher_logo)", async () => {
    loginAs(w.adminId);
    const settings = await getFreshSiteSettings();
    const audits = await auditCount();
    for (const kind of ["student_logo", "teacher_logo"]) {
      for (const [name, bytes, file] of await bad()) {
        const res = await postRoleLogo(kind, bytes, file);
        expect([400, 413], `${kind} / ${name}`).toContain(res.status);
        expect((await res.json()).error).toBeTruthy();
      }
    }
    expect(await imagesStored("student_logo")).toBe(0);
    expect(await imagesStored("teacher_logo")).toBe(0);
    expect(await getFreshSiteSettings()).toEqual(settings);
    expect(await auditCount()).toBe(audits);
  });

  it("personal pictures (student and teacher)", async () => {
    for (const who of [w.alice, teacherId]) {
      resetRequest();
      loginAs(who);
      for (const [name, bytes, file] of await bad()) {
        const res = await postPicture(bytes, file);
        expect([400, 413], `${who} / ${name}`).toContain(res.status);
      }
    }
    expect(await avatarsStored()).toBe(0);
    expect(await count("SELECT count(*)::int AS n FROM users WHERE avatar_version IS NOT NULL")).toBe(0);
    expect(await count("SELECT count(*)::int AS n FROM site_settings_audit WHERE action = 'avatar-add'")).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("C. what is stored: exactly a 256x256 WebP, metadata gone, the original never served", () => {
  it("personal picture", async () => {
    const original = await jpegWithExif();
    expect(original.toString("latin1")).toContain(MARKER);
    await givePicture(w.alice, original);
    const stored = (await getAvatarBytes(w.alice))!;
    const meta = await sharp(stored).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["webp", 256, 256]);
    expect(meta.exif).toBeUndefined();
    expect(stored.toString("latin1")).not.toContain(MARKER);

    loginAs(w.alice);
    const res = await userGet(w.alice);
    const served = Buffer.from(await res.arrayBuffer());
    expect(served.equals(stored)).toBe(true);
    expect(served.equals(original)).toBe(false);
    expect(served.toString("latin1")).not.toContain(MARKER);
  });

  it("role logo (and it is a different, re-encoded file)", async () => {
    const original = await jpegWithExif();
    loginAs(w.adminId);
    const { id } = await (await postRoleLogo("teacher_logo", original, "logo.jpg")).json();
    const row = (await w.rows("SELECT kind, mime, width, height, full_data, small_data FROM site_images WHERE id = $1", [id]))[0];
    const data = Buffer.from(row.full_data as Uint8Array);
    expect(row).toMatchObject({ kind: "teacher_logo", mime: "image/webp", width: 256, height: 256, small_data: null });
    const meta = await sharp(data).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["webp", 256, 256]);
    expect(data.toString("latin1")).not.toContain(MARKER);
    expect(data.equals(original)).toBe(false);
    loginAs(w.alice);
    const served = Buffer.from(await (await roleGet("teacher", `?v=${id}`)).arrayBuffer());
    expect(served.equals(data)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("D. who can fetch a personal picture, and the headers of every answer", () => {
  it("visibility matrix + never `public` caching + hardening headers on every response", async () => {
    await givePicture(w.alice);
    await givePicture(teacherId);

    const cases: [string, () => void, number, number, number][] = [
      // who, login, expect for Alice's picture, for the teacher's picture, for Bob's (no picture)
      ["Alice (student, own)", () => loginAs(w.alice), 200, 404, 404],
      ["Bob (other student)", () => loginAs(w.bob), 404, 404, 404],
      ["approved teacher", () => loginAs(teacher2Id), 200, 200, 404],
      ["the Main Admin", () => loginAs(w.adminId), 200, 200, 404],
    ];
    for (const [who, become, aliceStatus, teacherStatus, bobStatus] of cases) {
      resetRequest();
      become();
      const results = [await userGet(w.alice), await userGet(teacherId), await userGet(w.bob)];
      expect(results.map((r) => r.status), who).toEqual([aliceStatus, teacherStatus, bobStatus]);
      for (const r of results) {
        expect(r.headers.get("x-content-type-options"), who).toBe("nosniff");
        const cache = r.headers.get("cache-control") ?? "";
        expect(cache, who).toMatch(/^private/);
        expect(cache, who).not.toMatch(/public/);
        if (r.status === 200) {
          expect(r.headers.get("content-type")).toBe("image/webp");
          expect(r.headers.get("content-disposition")).toBe("inline");
          expect(r.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
        }
      }
    }
  });

  it("the Main Admin's own picture works, and only the Main Admin can fetch it", async () => {
    loginAs(w.adminId);
    expect((await postPicture(await png())).status).toBe(200);
    expect(await getAvatarBytes(w.adminId)).not.toBeNull();
    expect((await userGet(w.adminId)).status).toBe(200);
    loginAs(teacherId);
    expect((await userGet(w.adminId)).status).toBe(404);
    loginAs(w.alice);
    expect((await userGet(w.adminId)).status).toBe(404);
    logout();
    expect([401, 404]).toContain((await userGet(w.adminId)).status);
  });

  it("logged-out visitors get nothing from either avatar route", async () => {
    await givePicture(w.alice);
    loginAs(w.adminId);
    const { id } = await (await postRoleLogo("student_logo", await png())).json();
    logout();
    for (const res of [await userGet(w.alice), await userGet(w.alice, "?v=1"), await roleGet("student"), await roleGet("student", `?v=${id}`)]) {
      expect([401, 404]).toContain(res.status);
      expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
      expect(res.headers.get("cache-control") ?? "").not.toMatch(/public/);
    }
  });

  it("the role-logo route sends the same hardening headers and private caching", async () => {
    loginAs(w.adminId);
    const { id } = await (await postRoleLogo("student_logo", await png())).json();
    loginAs(w.bob);
    const res = await roleGet("student", `?v=${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe("inline");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res.headers.get("cache-control")).toMatch(/^private/);
    expect((await roleGet("student")).headers.get("cache-control")).toMatch(/^private/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("E. the PUBLIC site-images route never serves role logos", () => {
  it("student_logo and teacher_logo ids are 404 there (logged out and logged in); a background still works", async () => {
    const sid = await storeRoleLogo("student", await png(), w.adminId);
    const tid = await storeRoleLogo("teacher", await png(), w.adminId);
    const bg = await storeSiteImage("background", await sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 200, g: 190, b: 230 } } }).jpeg().toBuffer(), w.adminId);
    for (const become of [() => logout(), () => loginAs(w.alice), () => loginAs(w.adminId)]) {
      resetRequest();
      become();
      for (const id of [sid, tid]) {
        expect((await siteGet(id)).status, `id ${id}`).toBe(404);
        expect((await siteGet(id, "?size=small")).status).toBe(404);
        expect((await siteGet(id, "?v=1")).status).toBe(404);
      }
    }
    logout();
    expect((await siteGet(bg)).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("F. the switches", () => {
  it("switching the feature off hides pictures at once (route + rendered avatar), keeps the bytes, and back on shows them again", async () => {
    await givePicture(w.alice);
    resetRequest();
    loginAs(w.alice);
    expect((await userGet(w.alice)).status).toBe(200);
    expect(await layoutHtml()).toContain(`/api/avatars/user/${w.alice}?v=`);

    await setSwitches(false, true); // students off
    expect((await userGet(w.alice)).status).toBe(404);
    const off = await layoutHtml();
    expect(off).not.toContain("/api/avatars/user/");
    expect(off).toContain("avatar-ico"); // the built-in role icon instead
    loginAs(teacherId);
    expect((await userGet(w.alice)).status).toBe(404);
    loginAs(w.adminId);
    expect((await userGet(w.alice)).status).toBe(404);
    expect(await getAvatarBytes(w.alice)).not.toBeNull(); // kept, only hidden
    expect(await count("SELECT count(*)::int AS n FROM users WHERE id = " + w.alice + " AND avatar_version IS NOT NULL")).toBe(1);

    await setSwitches(true, true);
    loginAs(w.alice);
    expect((await userGet(w.alice)).status).toBe(200);
    expect(await layoutHtml()).toContain(`/api/avatars/user/${w.alice}?v=`);
  });

  it("the two roles are independent", async () => {
    await givePicture(w.alice);
    await givePicture(teacherId);

    await setSwitches(true, false);
    loginAs(w.adminId);
    expect([(await userGet(w.alice)).status, (await userGet(teacherId)).status]).toEqual([200, 404]);
    loginAs(teacherId);
    expect((await postPicture(await png())).status).toBe(400); // teachers may not add one while their switch is off
    loginAs(w.alice);
    expect((await postPicture(await png())).status).toBe(200);

    await setSwitches(false, true);
    loginAs(w.adminId);
    expect([(await userGet(w.alice)).status, (await userGet(teacherId)).status]).toEqual([404, 200]);
    loginAs(w.alice);
    expect((await postPicture(await png())).status).toBe(400);
    loginAs(teacher2Id);
    expect((await postPicture(await png())).status).toBe(200);
  });

  it('"Reset to default" brings the built-in icons back and turns both switches OFF (stored pictures kept but hidden)', async () => {
    await givePicture(w.alice);
    loginAs(w.adminId);
    const { id } = await (await postRoleLogo("student_logo", await png())).json();
    await saveSiteSettings({ ...(await getFreshSiteSettings()), teacherLogo: "icon-3" }, w.adminId);
    expect(await getFreshSiteSettings()).toMatchObject({ studentLogo: "upload", studentLogoImageId: id, teacherLogo: "icon-3", personalPicturesStudents: true });

    const r = await personalizeActions.resetPersonalizeAction();
    expect(r.error).toBeUndefined();
    expect(await getFreshSiteSettings()).toMatchObject({
      studentLogo: "icon-1", studentLogoImageId: null, teacherLogo: "icon-1", teacherLogoImageId: null,
      personalPicturesStudents: false, personalPicturesTeachers: false,
    });
    expect(await avatarsStored()).toBe(1); // kept
    loginAs(w.alice);
    expect((await userGet(w.alice)).status).toBe(404); // but hidden
    expect((await roleGet("student")).status).toBe(404); // the uploaded role logo is no longer used
    expect(await layoutHtml()).not.toContain("/api/avatars/");
    expect(await count("SELECT count(*)::int AS n FROM site_settings_audit WHERE action = 'reset'")).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("G. audit trail", () => {
  it("every avatar change has who + when, and no row ever holds image data", async () => {
    await givePicture(w.alice); // avatar-add (Alice)
    await givePicture(w.bob);
    loginAs(w.alice);
    expect((await postPicture(await jpegWithExif(), "a.jpg")).status).toBe(200); // a replacement = another avatar-add
    resetRequest();
    loginAs(w.adminId);
    await avatarActions.removeAvatarAdminAction(form({ user_id: String(w.bob) })); // avatar-remove (admin)
    await postRoleLogo("student_logo", await jpegWithExif(), "l.jpg"); // role-logo
    await postRoleLogo("background", await png(), "b.png"); // upload
    await setSwitches(false, false); // avatar-switches
    await personalizeActions.resetPersonalizeAction(); // reset
    resetRequest();
    loginAs(w.alice);
    const { removeMyPictureAction } = await import("@/app/actions/profile");
    await removeMyPictureAction(); // avatar-remove (self)

    const rows = await w.rows("SELECT action, changed_by, changed_at, summary FROM site_settings_audit ORDER BY id");
    const actions = new Set(rows.map((r) => r.action as string));
    for (const a of ["avatar-add", "avatar-remove", "avatar-switches", "role-logo", "upload", "reset"]) expect(actions.has(a), a).toBe(true);

    for (const r of rows) {
      expect(r.changed_by, r.action as string).not.toBeNull();
      expect(r.changed_at, r.action as string).toBeTruthy();
      const text = JSON.stringify(r.summary);
      expect(text.length).toBeLessThan(2000);
      expect(text).not.toMatch(/RIFF|WEBP|JFIF|PNG|data:image/);
      expect(text).not.toContain(MARKER);
      expect(text).not.toMatch(/[A-Za-z0-9+/=]{80,}/); // no base64 blob (a sha256 is 64 hex characters)
      expect(text).not.toMatch(/\[\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*\d+/); // no byte array
    }
    const adds = rows.filter((r) => r.action === "avatar-add").map((r) => r.changed_by);
    expect(adds).toEqual(expect.arrayContaining([w.alice, w.bob]));
    const removes = rows.filter((r) => r.action === "avatar-remove");
    expect(removes.map((r) => r.changed_by)).toEqual(expect.arrayContaining([w.adminId, w.alice]));
    expect(removes.find((r) => r.changed_by === w.adminId)!.summary).toMatchObject({ userId: w.bob, by: "admin" });
    expect(rows.find((r) => r.action === "role-logo")!.changed_by).toBe(w.adminId);
    expect(rows.find((r) => r.action === "avatar-switches")!.changed_by).toBe(w.adminId);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("H. upload rate limit", () => {
  it("the 11th upload within the hour is refused with 429; another person is not affected; nothing extra is stored", async () => {
    loginAs(w.alice);
    const img = await png();
    for (let i = 0; i < 10; i++) expect((await postPicture(img)).status, `upload ${i + 1}`).toBe(200);
    const stored = (await getAvatarBytes(w.alice))!;
    const res = await postPicture(await jpegWithExif());
    expect(res.status).toBe(429);
    expect((await getAvatarBytes(w.alice))!.equals(stored)).toBe(true); // still the 10th picture
    expect(await count("SELECT count(*)::int AS n FROM site_settings_audit WHERE action = 'avatar-add'")).toBe(10);
    loginAs(w.bob);
    expect((await postPicture(img)).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("I. the marking scheme and other students' data stay out of the new student-reachable code", () => {
  const studentReachable = [
    ...walk("app/profile"),
    ...walk("app/api/avatars"),
    "app/actions/profile.ts",
    "app/privacy/page.tsx",
    ...fs.readdirSync("components").filter((f) => /^(Avatar|RemovePictureForm)/.test(f)).map((f) => `components/${f}`),
    ...fs.readdirSync("lib").filter((f) => /^avatar/.test(f)).map((f) => `lib/${f}`),
  ];

  it("lists the files we expect", () => {
    expect(studentReachable.length).toBeGreaterThanOrEqual(12);
    expect(studentReachable.map((f) => f.replace(/\\/g, "/"))).toEqual(expect.arrayContaining(["app/profile/page.tsx", "app/profile/avatar/route.ts", "lib/avatars.ts", "components/Avatar.tsx"]));
  });

  it("none of them mentions mark schemes, correct options or accepted answers", () => {
    for (const f of studentReachable) {
      const src = read(f);
      expect(src, f).not.toMatch(/mark_schemes|correct_option|accepted_answers|awarded_points|review_reason|original_mark|marking[ _-]?scheme|\bscheme\b/i);
    }
  });

  it("lib/student and the student pages never read avatar columns of other people", () => {
    for (const f of [...walk("lib/student"), ...walk("app/test"), ...walk("app/history"), ...walk("app/subjects"), ...walk("app/help")]) {
      expect(read(f), f).not.toMatch(/avatar/i);
    }
    // the only student page that shows a picture is the dashboard, and it passes the student's OWN version only
    expect(read("app/dashboard/page.tsx")).toContain("avatarVersion: user.avatarVersion");
  });

  it("a student's rendered pages never contain another student's picture address or any avatar data of theirs", async () => {
    await givePicture(w.alice);
    await givePicture(w.bob);
    const secretUrl = `/api/avatars/user/${w.bob}`;
    resetRequest();
    loginAs(w.alice);
    const pages = [await layoutHtml(), await html(await DashboardPage()), await html(await HistoryPage()), await html(await ProfilePage())];
    for (const p of pages) {
      expect(p).not.toContain(secretUrl);
      expect(p).not.toMatch(SECRET_PATTERN);
    }
    expect(pages.join("")).toContain(`/api/avatars/user/${w.alice}?v=`); // her own is there
    for (const tree of [await DashboardPage(), await HistoryPage()]) {
      expect(flattenKeys(tree)).not.toContain("avatarVersion");
      expect(flattenKeys(tree)).not.toContain("avatar_version");
    }
  });

  it("while a teacher's student list does show the pictures (the Main Admin and teachers may see them)", async () => {
    await givePicture(w.bob);
    for (const who of [teacherId, w.adminId]) {
      resetRequest();
      loginAs(who);
      const page = await html(await StudentsPage({ searchParams: Promise.resolve({}) }));
      expect(page, `viewer ${who}`).toContain(`/api/avatars/user/${w.bob}?v=`);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("J. rendered markup: names, lazy loading, fixed sizes", () => {
  it("header avatar: a picture has alt = the person's name, loading=lazy and fixed width/height", async () => {
    await givePicture(w.alice);
    loginAs(w.alice);
    const tags = imgTags(await layoutHtml());
    expect(tags).toHaveLength(1);
    expect(tags[0]).toContain('alt="Alice"');
    expect(tags[0]).toContain('loading="lazy"');
    expect(tags[0]).toMatch(/width="\d+"/);
    expect(tags[0]).toMatch(/height="\d+"/);
    expect(tags[0]).toContain(`src="/api/avatars/user/${w.alice}?v=`);
  });

  it("header avatar without a picture: an icon labelled with the name (aria-label), or the uploaded role logo as a lazy, sized image", async () => {
    loginAs(w.alice);
    const icon = await layoutHtml();
    expect(imgTags(icon)).toHaveLength(0);
    expect(icon).toMatch(/class="avatar-ico"[^>]*aria-label="alice"|aria-label="alice"[^>]*class="avatar-ico"|aria-label="Alice"/i);

    loginAs(w.adminId);
    const { id } = await (await postRoleLogo("student_logo", await png())).json();
    loginAs(w.alice);
    const tags = imgTags(await layoutHtml());
    expect(tags).toHaveLength(1);
    expect(tags[0]).toContain(`src="/api/avatars/role/student?v=${id}"`);
    expect(tags[0]).toMatch(/alt="Alice"/);
    expect(tags[0]).toContain('loading="lazy"');
    expect(tags[0]).toMatch(/width="\d+"/);
    expect(tags[0]).toMatch(/height="\d+"/);
  });

  it("the Main Admin's header avatar is the school logo, labelled", async () => {
    loginAs(w.adminId);
    const tags = imgTags(await layoutHtml());
    expect(tags).toHaveLength(1);
    expect(tags[0]).toMatch(/alt="[^"]+"/);
    expect(tags[0]).not.toContain("/api/avatars/user/");
  });

  for (const [role, id] of [["student", () => w.alice], ["teacher", () => teacherId]] as const) {
    it(`profile page for a ${role}: switch ON shows the large picture and the form; switch OFF explains the standard logo`, async () => {
      await givePicture(id());
      resetRequest();
      loginAs(id());
      const on = await html(await ProfilePage());
      const tags = imgTags(on);
      expect(tags).toHaveLength(1);
      expect(tags[0]).toContain('loading="lazy"');
      expect(tags[0]).toContain('width="64"');
      expect(tags[0]).toContain('height="64"');
      expect(tags[0]).toMatch(/alt="(alice|terry|Alice|Terry)"/);
      expect(tags[0]).toContain(`/api/avatars/user/${id()}?v=`);
      expect(on).toContain("My profile");
      expect(on).toContain('href="/privacy"');
      expect(on).not.toContain("cannot add a picture");

      await setSwitches(role !== "student", role !== "teacher");
      const off = await html(await ProfilePage());
      expect(imgTags(off)).toHaveLength(0);
      expect(off).toContain(`standard ${role} logo`);
      expect(off).toContain("avatar-ico");
      expect(off).not.toContain("/api/avatars/user/");
    });
  }

  it("profile page for the Main Admin: the upload form is there and no picture address before one is added", async () => {
    loginAs(w.adminId);
    const page = await html(await ProfilePage());
    expect(page).not.toContain("cannot add a picture");
    expect(page).not.toContain("/api/avatars/user/");
  });

  it("the Privacy page needs no login and shows no picture address", async () => {
    await givePicture(w.alice);
    resetRequest();
    logout();
    const page = await html(await PrivacyPage());
    expect(page).toContain("Privacy");
    expect(page).toMatch(/profile picture/i);
    expect(page).not.toContain("/api/avatars/");
    const layout = await layoutHtml(); // logged out
    expect(layout).not.toContain("/api/avatars/");
  });
});
