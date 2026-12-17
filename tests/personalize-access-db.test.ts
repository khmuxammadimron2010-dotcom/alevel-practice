// "Personalize your website" (/admin/personalize): who may use it, what the upload route accepts, hostile form values, the
// audit trail, what the rendered pages show, the public picture route and the marking-scheme secrecy.
// REAL guards (lib/auth.ts), REAL actions / route handlers / pages, real signed session cookies, on a throw-away in-memory
// Postgres. Only the web framework layer is faked (cookies, redirect). The real database is never touched.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { flattenTree, loginAs, logout, outcome, resetRequest, seedWorld, type World } from "./security/env";
import * as personalizeActions from "@/app/actions/personalize";
import PersonalizePage from "@/app/admin/personalize/page";
import { GET as uploadGet, POST as uploadPost } from "@/app/admin/personalize/upload/route";
import { GET as imageRoute } from "@/app/api/site-images/[id]/route";
import LoginPage from "@/app/login/page";
import RootLayout, { generateMetadata } from "@/app/layout";
import { DEFAULT_SETTINGS, ORIGINAL_LOGO_URL, minVeil, settingsCss, siteLogoUrl, veilKeepsAA } from "@/lib/site-settings";
import { clearSiteSettingsCache, getSiteSettings, resetSchoolPhotoCheck, saveSiteSettings } from "@/lib/site-settings-server";
import { storeSiteImage } from "@/lib/site-images";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let w: World;
let teacherId: number;
let pendingId: number;

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
};
const saveForm = (over: Record<string, string> = {}) =>
  form({
    background: "gradient-dawn", veil: "93", blur: "4", accent: "logo", schoolName: "Dombit International School", welcomeLine: "Hi",
    defaultTheme: "light", animations: "normal", corners: "rounded", shadows: "soft", logo: "original", ...over,
  });

const solid = (kind: "png" | "jpeg" | "webp" | "gif") => {
  const img = sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 98, g: 54, b: 151 } } });
  return kind === "png" ? img.png().toBuffer() : kind === "jpeg" ? img.jpeg().toBuffer() : kind === "webp" ? img.webp().toBuffer() : img.gif().toBuffer();
};

/** A POST to the upload route, like the browser's form would send it. */
function upload(kind: string, bytes: Uint8Array | Buffer, name = "picture.png", headers: Record<string, string> = {}): Promise<Response> {
  const f = new FormData();
  f.append("kind", kind);
  f.append("file", new File([bytes as BlobPart], name));
  return uploadPost(new Request("http://localhost/admin/personalize/upload", { method: "POST", body: f, headers }));
}

/** Everything the feature can change, so a refused request can be shown to have changed nothing. */
async function snapshot() {
  const one = async (sql: string) => JSON.stringify((await w.rows(sql)).map((r) => ({ ...r })));
  return {
    settings: await one("SELECT id, settings, updated_by FROM site_settings ORDER BY id"),
    images: await one("SELECT id, kind, sha256 FROM site_images ORDER BY id"),
    audit: await one("SELECT id, action FROM site_settings_audit ORDER BY id"),
  };
}

beforeAll(async () => {
  w = await seedWorld();
  const user = async (email: string, role: string, status: string | null) =>
    (await w.rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ($1, $2, 'not-a-real-hash', $3, $4) RETURNING id", [email, email.split("@")[0], role, status]))[0].id as number;
  teacherId = await user("terry@redteam.test", "teacher", "approved");
  pendingId = await user("pat@redteam.test", "teacher", "pending");
}, 60_000);

beforeEach(async () => {
  resetRequest();
  await w.rows("DELETE FROM site_settings_audit");
  await w.rows("DELETE FROM site_settings");
  await w.rows("DELETE FROM site_images");
  clearSiteSettingsCache();
  resetSchoolPhotoCheck(null);
});

// ---------------------------------------------------------------------------------------------------------------
describe("(a) only the Hakimov may use it", () => {
  const visitors: [string, () => void][] = [
    ["a logged-out visitor", () => logout()],
    ["a student", () => loginAs(w.alice)],
    ["an approved teacher", () => loginAs(teacherId)],
    ["a teacher waiting for approval", () => loginAs(pendingId)],
  ];

  for (const [who, become] of visitors) {
    it(`${who} is refused by the page, the upload route and every action, and nothing changes`, async () => {
      const before = await snapshot();
      become();
      expect((await outcome(() => PersonalizePage())).kind, "page").not.toBe("ok");
      expect((await outcome(() => uploadGet())).kind, "upload GET").not.toBe("ok");
      expect((await outcome(async () => upload("background", await solid("png")))).kind, "upload POST").not.toBe("ok");
      const actions = Object.entries(personalizeActions).filter(([, fn]) => typeof fn === "function");
      expect(actions.length).toBeGreaterThanOrEqual(2);
      for (const [name, fn] of actions) {
        const result = await outcome(() => (fn as (a: unknown, b: FormData) => Promise<unknown>)({}, saveForm({ schoolName: "Hacked School" })));
        expect(result.kind, name).not.toBe("ok");
      }
      expect(await snapshot()).toEqual(before);
    });
  }

  it("the Hakimov can open the page, save, reset and upload", async () => {
    loginAs(w.adminId);
    expect((await outcome(() => PersonalizePage())).kind).toBe("ok");
    expect((await personalizeActions.savePersonalizeAction({}, saveForm())).done).toBeTruthy();
    expect((await personalizeActions.resetPersonalizeAction()).done).toBeTruthy();
    expect((await upload("background", await solid("png"))).status).toBe(200);
  });

  it("requireAdmin is the very first await of the page, the route handlers and every exported action", () => {
    for (const file of ["app/actions/personalize.ts", "app/admin/personalize/page.tsx", "app/admin/personalize/upload/route.ts"]) {
      const source = read(file);
      const parts = source.split(/^export\s+(?:default\s+)?async\s+function\s+/m).slice(1);
      expect(parts.length, file).toBeGreaterThan(0);
      for (const body of parts) {
        const firstAwait = /\bawait\s+(\w+)/.exec(body.slice(body.indexOf("{")));
        expect(firstAwait?.[1], `${file}: ${body.slice(0, 40)}`).toBe("requireAdmin");
      }
      expect(source).not.toMatch(/\brequireStaff\(\)/);
    }
    // every exported function of the actions file is found by the loop above
    const exported = [...read("app/actions/personalize.ts").matchAll(/^export\s+async\s+function\s+(\w+)/gm)].map((m) => m[1]).sort();
    expect(exported).toEqual(Object.keys(personalizeActions).sort());
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("(b) the upload route", () => {
  beforeEach(() => loginAs(w.adminId));

  const refusedAndNothingSaved = async (make: () => Promise<Response>, ...statuses: number[]) => {
    const before = await snapshot();
    const res = await make();
    expect(statuses).toContain(res.status);
    if (res.status !== 403) expect(typeof (await res.json()).error).toBe("string");
    expect(await snapshot()).toEqual(before);
  };

  it("a cross-origin POST is refused with 403", async () => {
    await refusedAndNothingSaved(async () => upload("background", await solid("png"), "a.png", { origin: "https://evil.example", host: "school.example" }), 403);
  });

  it("the same origin is accepted", async () => {
    const res = await upload("background", await solid("png"), "a.png", { origin: "https://school.example", host: "school.example" });
    expect(res.status).toBe(200);
  });

  it("a request that announces more than 3 MB is refused before it is read", async () => {
    await refusedAndNothingSaved(async () => upload("background", await solid("png"), "a.png", { "content-length": String(5 * 1024 * 1024) }), 413, 400);
  });

  it("a file bigger than 3 MB is refused", async () => {
    const big = Buffer.concat([await solid("png"), Buffer.alloc(3 * 1024 * 1024 + 10)]);
    await refusedAndNothingSaved(async () => upload("background", big), 413, 400);
  });

  it("SVG, HTML, GIF and text are refused whatever they are called", async () => {
    const files: [string, Buffer | Uint8Array][] = [
      ["logo.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
      ["page.png", Buffer.from("<!doctype html><script>alert(1)</script>")],
      ["anim.png", await solid("gif")],
      ["anim.jpg", await solid("gif")],
      ["notes.png", Buffer.from("just some text pretending to be a picture")],
      ["notes.jpg", Buffer.from("just some text pretending to be a picture")],
      ["empty.png", Buffer.alloc(0)],
    ];
    for (const [name, bytes] of files) {
      for (const kind of ["background", "logo"]) {
        await refusedAndNothingSaved(() => upload(kind, bytes, name), 400);
      }
    }
  });

  it("an unknown kind or a missing file is refused", async () => {
    await refusedAndNothingSaved(async () => upload("avatar", await solid("png")), 400);
    const f = new FormData();
    f.append("kind", "background");
    await refusedAndNothingSaved(() => uploadPost(new Request("http://localhost/x", { method: "POST", body: f })), 400);
  });

  it("a real PNG, JPEG or WebP is accepted as a background and stored re-encoded", async () => {
    for (const kind of ["png", "jpeg", "webp"] as const) {
      const res = await upload("background", await solid(kind), `bg.${kind}`);
      expect(res.status, kind).toBe(200);
      const { id } = await res.json();
      const row = (await w.rows("SELECT kind, mime, small_data FROM site_images WHERE id = $1", [id]))[0];
      expect(row.kind).toBe("background");
      expect(row.mime).toBe("image/webp");
      expect(row.small_data).not.toBeNull();
      expect(await (async () => (await getSiteSettings()))()).toMatchObject({ background: "upload", backgroundImageId: id });
    }
  });

  it("the logo must be a PNG", async () => {
    await refusedAndNothingSaved(async () => upload("logo", await solid("jpeg"), "logo.png"), 400);
    await refusedAndNothingSaved(async () => upload("logo", await solid("webp"), "logo.png"), 400);
    const ok = await upload("logo", await solid("png"), "logo.png");
    expect(ok.status).toBe(200);
    const { id } = await ok.json();
    expect((await w.rows("SELECT kind, mime FROM site_images WHERE id = $1", [id]))[0]).toMatchObject({ kind: "logo", mime: "image/png" });
    expect((await getSiteSettings()).logoImageId).toBe(id);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("(c) reset restores the original look and logo", () => {
  it("save + upload a logo, then reset: DEFAULT_SETTINGS and /dis-logo.png are back", async () => {
    loginAs(w.adminId);
    const logo = await (await upload("logo", await solid("png"))).json();
    expect(siteLogoUrl(await getSiteSettings())).toContain(`/api/site-images/${logo.id}`);
    const saved = await personalizeActions.savePersonalizeAction({}, saveForm({ background: "gradient-dusk", accent: "plum", schoolName: "Other School", corners: "sharp", shadows: "none", animations: "off", defaultTheme: "dark", logo: "uploaded" }));
    expect(saved.settings).toMatchObject({ accent: "plum", schoolName: "Other School", corners: "sharp", logoImageId: logo.id });

    const reset = await personalizeActions.resetPersonalizeAction();
    expect(reset.error).toBeUndefined();
    clearSiteSettingsCache(); // read it back from the database, not from memory
    const after = await getSiteSettings();
    expect({ ...after, version: 0 }).toEqual(DEFAULT_SETTINGS);
    expect(after.version).toBeGreaterThan(0);
    expect(after.logoImageId).toBeNull();
    expect(siteLogoUrl(after)).toBe(ORIGINAL_LOGO_URL);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("(d) hostile form values are clamped or defaulted", () => {
  beforeEach(() => loginAs(w.adminId));

  it("veil 0 with a photo, blur 999, bad enums, a script as the school name and a made-up picture id", async () => {
    const evil = "</style><script>alert(1)</script>";
    const result = await personalizeActions.savePersonalizeAction(
      {},
      saveForm({
        background: "school", veil: "0", blur: "999", accent: "<script>", defaultTheme: "evil", animations: "x", corners: "x", shadows: "x",
        schoolName: evil, welcomeLine: evil.repeat(40), logo: "uploaded", backgroundImageId: "1", logoImageId: "1", role: "admin",
      }),
    );
    expect(result.error).toBeUndefined();
    clearSiteSettingsCache();
    const s = await getSiteSettings();
    expect(s.background).toBe("school");
    expect(s.veil).toBeGreaterThanOrEqual(minVeil("school"));
    expect(s.veil).toBeGreaterThanOrEqual(88);
    expect(veilKeepsAA(s.veil)).toBe(true);
    expect(s.blur).toBe(12);
    expect(s).toMatchObject({ accent: "logo", defaultTheme: "light", animations: "normal", corners: "rounded", shadows: "soft", backgroundImageId: null, logoImageId: null });
    expect(Array.from(s.schoolName).length).toBeLessThanOrEqual(80);
    expect(Array.from(s.welcomeLine).length).toBeLessThanOrEqual(160);
    expect(result.warnings?.some((x) => /veil/i.test(x))).toBe(true);
    // typed text never reaches the CSS, and nothing can close the <style> tag
    const css = settingsCss(s);
    expect(css).not.toMatch(/[<>]/);
    expect(css).not.toContain("alert");
    expect((await w.rows("SELECT role FROM users WHERE id = $1", [w.adminId]))[0].role).toBe("admin");
  });

  it("not-a-number and out-of-range numbers fall back to safe values", async () => {
    for (const [veil, blur] of [["abc", "-5"], ["1e9", "NaN"], ["-40", "3.7"], ["500", ""]]) {
      await personalizeActions.savePersonalizeAction({}, saveForm({ background: "school", veil, blur }));
      clearSiteSettingsCache();
      const s = await getSiteSettings();
      expect(Number.isInteger(s.veil) && s.veil >= minVeil("school") && s.veil <= 100, `veil ${veil}`).toBe(true);
      expect(veilKeepsAA(s.veil)).toBe(true);
      expect(Number.isInteger(s.blur) && s.blur >= 0 && s.blur <= 12, `blur ${blur}`).toBe(true);
    }
  });

  it("the upload background choice without a picture is refused, and a bad stored value is cleaned on the way in", async () => {
    const r = await personalizeActions.savePersonalizeAction({}, saveForm({ background: "upload" }));
    expect(r.error).toMatch(/upload your picture/i);
    const direct = await saveSiteSettings({ ...DEFAULT_SETTINGS, background: "upload", backgroundImageId: 424242, veil: 1 }, w.adminId);
    expect(direct.settings.background).toBe("none"); // no such picture
    expect(direct.settings.backgroundImageId).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("(e) the audit trail", () => {
  it("one row per save, reset and upload with who and when, and never image bytes", async () => {
    loginAs(w.adminId);
    await personalizeActions.savePersonalizeAction({}, saveForm({ accent: "plum" }));
    await upload("logo", await solid("png"));
    await personalizeActions.resetPersonalizeAction();

    const rows = await w.rows("SELECT id, changed_by, changed_at, action, summary FROM site_settings_audit ORDER BY id");
    const count = (a: string) => rows.filter((r) => r.action === a).length;
    expect(count("upload")).toBe(1);
    expect(count("reset")).toBe(1);
    expect(count("save")).toBe(2); // the form's save + the save the logo upload makes
    expect(rows.length).toBe(4);
    for (const r of rows) {
      expect(r.changed_by).toBe(w.adminId);
      expect(r.changed_at).toBeTruthy();
      const text = JSON.stringify(r.summary);
      expect(text.length).toBeLessThan(2000);
      expect(text).not.toMatch(/iVBOR|full_data|small_data|\\u0089PNG|UklGR/); // base64 of PNG / WebP headers, column names
    }
    const savedRow = rows.find((r) => r.action === "save");
    expect(JSON.stringify(savedRow?.summary)).toContain("accent");
    const uploadRow = rows.find((r) => r.action === "upload");
    expect(uploadRow?.summary).toMatchObject({ kind: "logo" });
  });

  it("a refused request writes no audit row", async () => {
    loginAs(w.alice);
    await outcome(() => personalizeActions.savePersonalizeAction({}, saveForm()));
    await outcome(() => personalizeActions.resetPersonalizeAction());
    expect(await w.rows("SELECT id FROM site_settings_audit")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("(f) saved settings reach the pages everybody sees", () => {
  it("the school name and the welcome line show on the login page and in the layout (read back from the database)", async () => {
    loginAs(w.adminId);
    const r = await personalizeActions.savePersonalizeAction({}, saveForm({ schoolName: "Maple Academy ZZ", welcomeLine: "Hello from Maple ZZ", defaultTheme: "dark", animations: "off", accent: "indigo" }));
    expect(r.error).toBeUndefined();
    logout();
    clearSiteSettingsCache();

    const login = flattenTree(await LoginPage({ searchParams: Promise.resolve({}) }));
    expect(login).toContain("Maple Academy ZZ");
    expect(login).toContain("Hello from Maple ZZ");
    // the logo is drawn by <SchoolMark site=...>: its props carry the settings, the markup (both files) is tested in design.test.ts
    expect(login).toContain("164");

    const layout = flattenTree(await RootLayout({ children: null }));
    expect(layout).toContain("Maple Academy ZZ");
    expect(layout).toContain("dark"); // data-default-theme
    expect(layout).toContain("off"); // data-motion
    expect(layout).toContain("--primary"); // the accent variables

    const meta = await generateMetadata();
    expect(JSON.stringify(meta)).toContain("Maple Academy ZZ");
  });

  it("an empty welcome line hides the line, and a hostile name is shown as text only", async () => {
    loginAs(w.adminId);
    await personalizeActions.savePersonalizeAction({}, saveForm({ schoolName: "<img src=x onerror=alert(1)>", welcomeLine: "" }));
    logout();
    const tree = await LoginPage({ searchParams: Promise.resolve({}) });
    const text = flattenTree(tree);
    expect(text).toContain("<img src=x onerror=alert(1)>"); // a plain string child: React escapes it when it renders
    expect(text).not.toContain("Welcome back! Log in to practise");
    expect(settingsCss(await getSiteSettings())).not.toContain("onerror");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("(g) the public picture route", () => {
  const get = (idPart: string, query = "") => imageRoute(new Request(`http://localhost/api/site-images/${idPart}${query}`), { params: Promise.resolve({ id: idPart }) });

  it("sends safe headers, the right type, and caches for a year only with ?v=", async () => {
    const logoId = await storeSiteImage("logo", await solid("png"), w.adminId);
    const bgId = await storeSiteImage("background", await solid("jpeg"), w.adminId);

    const logo = await get(String(logoId), "?v=1");
    expect(logo.status).toBe(200);
    expect(logo.headers.get("content-type")).toBe("image/png");
    expect(logo.headers.get("x-content-type-options")).toBe("nosniff");
    expect(logo.headers.get("content-security-policy")).toMatch(/sandbox/);
    expect(logo.headers.get("content-security-policy")).toMatch(/default-src 'none'/);
    expect(logo.headers.get("cache-control")).toMatch(/max-age=31536000/);
    expect(logo.headers.get("cache-control")).toMatch(/immutable/);
    const bytes = Buffer.from(await logo.arrayBuffer());
    expect(bytes.subarray(1, 4).toString()).toBe("PNG");

    const bg = await get(String(bgId), "?size=small");
    expect(bg.headers.get("content-type")).toBe("image/webp");
    expect(bg.headers.get("cache-control")).not.toMatch(/immutable/);
    expect(bg.headers.get("cache-control")).toMatch(/max-age=300/);
    expect(bg.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("a bad, unknown or odd id is a plain 404", async () => {
    for (const id of ["abc", "0", "-1", "999999", "1e3", "1.5", "00000000000", "1;DROP", "%00", ""]) {
      const res = await get(id);
      expect(res.status, id).toBe(404);
      expect(res.headers.get("content-type")).toMatch(/text\/plain/);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("(h) the marking scheme still never reaches students", () => {
  const files = [
    "lib/site-settings.ts", "lib/site-settings-server.ts", "lib/site-images.ts", "app/api/site-images/[id]/route.ts",
    "app/actions/personalize.ts", "app/admin/personalize/page.tsx", "app/admin/personalize/PersonalizeForm.tsx", "app/admin/personalize/upload/route.ts",
    "migrations/015_site_settings.sql",
  ];

  it("nothing in the new code touches mark_schemes or any scheme column", () => {
    for (const f of files) expect(read(f), f).not.toMatch(/mark_schemes|correct_option|accepted_answers|awarded_points|review_reason|original_mark/i);
  });

  it("tests/scheme-secrecy.test.ts pins the new files as admin-only", () => {
    const secrecy = read("tests/scheme-secrecy.test.ts");
    for (const f of ["app/actions/personalize.ts", "app/admin/personalize/page.tsx", "app/admin/personalize/upload/route.ts"]) expect(secrecy, f).toContain(f);
    expect(secrecy).toMatch(/adminActionFiles = \[[^\]]*"personalize"/);
  });

  it("the three tables hold no student data columns", async () => {
    const cols = await w.rows(
      "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('site_settings', 'site_images', 'site_settings_audit')",
    );
    expect(cols.filter((c) => /answer|mark|scheme|attempt|password|email/i.test(String(c.column_name)))).toEqual([]);
  });
});
