// "My profile", the personal-picture upload route, the Privacy page, the new Personalize fields and the Main Admin's
// "remove picture" action. REAL guards, REAL actions / route handlers / pages, real signed session cookies, on a throw-away
// in-memory Postgres (the real database is never touched). Only the web framework layer is faked (cookies, redirect).
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { flattenTree, loginAs, logout, outcome, resetRequest, seedWorld, type World } from "./security/env";
import * as profileActions from "@/app/actions/profile";
import * as avatarActions from "@/app/actions/avatars";
import * as personalizeActions from "@/app/actions/personalize";
import ProfilePage from "@/app/profile/page";
import PrivacyPage from "@/app/privacy/page";
import { POST as avatarPost, GET as avatarGet } from "@/app/profile/avatar/route";
import { POST as uploadPost } from "@/app/admin/personalize/upload/route";
import { DEFAULT_SETTINGS } from "@/lib/site-settings";
import { clearSiteSettingsCache, getSiteSettings, saveSiteSettings } from "@/lib/site-settings-server";

let w: World;
let teacherId: number;
let pendingId: number;

const png = () => sharp({ create: { width: 80, height: 60, channels: 3, background: { r: 98, g: 54, b: 151 } } }).png().toBuffer();
const gif = () => sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 1, g: 2, b: 3 } } }).gif().toBuffer();

/** A POST to the personal-picture route, like the profile form would send it. */
function post(bytes: Uint8Array | Buffer, name = "me.png", headers: Record<string, string> = {}, extra: Record<string, string> = {}) {
  const f = new FormData();
  f.append("file", new File([bytes as BlobPart], name));
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  return avatarPost(new Request("http://localhost/profile/avatar", { method: "POST", body: f, headers }));
}
/** A POST to the admin role-logo upload. */
function roleLogoPost(kind: string, bytes: Uint8Array | Buffer, headers: Record<string, string> = {}) {
  const f = new FormData();
  f.append("kind", kind);
  f.append("file", new File([bytes as BlobPart], "logo.png"));
  return uploadPost(new Request(`http://localhost/admin/personalize/upload?kind=${kind}`, { method: "POST", body: f, headers }));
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

async function setSwitches(students: boolean, teachers: boolean) {
  await saveSiteSettings({ ...DEFAULT_SETTINGS, personalPicturesStudents: students, personalPicturesTeachers: teachers }, w.adminId);
}
const pictureOf = async (id: number) => (await w.rows("SELECT avatar_version FROM users WHERE id = $1", [id]))[0].avatar_version;
const storedCount = async () => Number((await w.rows("SELECT count(*)::int AS n FROM user_avatars"))[0].n);

beforeAll(async () => {
  w = await seedWorld();
  const user = async (email: string, role: string, status: string | null) =>
    (await w.rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ($1, $2, 'not-a-real-hash', $3, $4) RETURNING id", [email, email.split("@")[0], role, status]))[0].id as number;
  teacherId = await user("terry@redteam.test", "teacher", "approved");
  pendingId = await user("pat@redteam.test", "teacher", "pending");
}, 60_000);

beforeEach(async () => {
  resetRequest();
  await w.rows("DELETE FROM login_attempts");
  await w.rows("DELETE FROM user_avatars");
  await w.rows("UPDATE users SET avatar_version = NULL, must_change_password = false");
  await w.rows("DELETE FROM site_settings_audit");
  await w.rows("DELETE FROM site_settings");
  clearSiteSettingsCache();
  await setSwitches(true, true);
});

describe("(a) logged-out and blocked people are refused", () => {
  it("logged out: page redirects, route 401, actions refuse, nothing stored", async () => {
    logout();
    expect((await outcome(() => ProfilePage())).kind).toBe("redirect");
    expect((await post(await png())).status).toBe(401);
    expect((await profileActions.removeMyPictureAction()).error).toBeTruthy();
    expect(await storedCount()).toBe(0);
  });

  it("a teacher waiting for approval and a student who must change the password are refused too", async () => {
    loginAs(pendingId);
    expect((await outcome(() => ProfilePage())).kind).toBe("redirect");
    expect((await post(await png())).status).toBe(401);
    resetRequest();
    await w.rows("UPDATE users SET must_change_password = true WHERE id = $1", [w.alice]);
    loginAs(w.alice);
    expect((await outcome(() => ProfilePage())).kind).toBe("redirect");
    expect((await post(await png())).status).toBe(401);
    expect(await storedCount()).toBe(0);
  });

  it("the upload route has no GET", async () => {
    expect((await avatarGet()).status).toBe(405);
  });
});

describe("(b) students and teachers and their own picture", () => {
  it("a student can add, replace and remove their own picture when the switch is on", async () => {
    loginAs(w.alice);
    expect((await outcome(() => ProfilePage())).kind).toBe("ok");
    expect((await post(await png())).status).toBe(200);
    const first = await pictureOf(w.alice);
    expect(first).not.toBeNull();
    await new Promise((r) => setTimeout(r, 5));
    expect((await post(await png())).status).toBe(200);
    expect(Number(await pictureOf(w.alice))).toBeGreaterThan(Number(first));
    expect(await storedCount()).toBe(1);
    expect((await profileActions.removeMyPictureAction()).done).toBeTruthy();
    expect(await pictureOf(w.alice)).toBeNull();
    expect(await storedCount()).toBe(0);
  });

  it("an approved teacher can too", async () => {
    loginAs(teacherId);
    expect((await post(await png())).status).toBe(200);
    expect(await pictureOf(teacherId)).not.toBeNull();
  });

  it("is refused with a plain message when the switch for that role is off (nothing saved)", async () => {
    await setSwitches(false, true);
    loginAs(w.alice);
    const res = await post(await png());
    expect(res.status).toBe(400);
    expect(typeof (await res.json()).error).toBe("string");
    expect(await storedCount()).toBe(0);
    // the teacher switch is still on
    resetRequest();
    loginAs(teacherId);
    expect((await post(await png())).status).toBe(200);
  });

  it("the profile page says the standard logo is used when the switch is off", async () => {
    await setSwitches(false, false);
    loginAs(w.alice);
    const r = await outcome(() => ProfilePage());
    expect(r.kind).toBe("ok");
    expect(flattenTree((r as { value: unknown }).value)).toMatch(/standard\s+student\s+logo/);
  });

  it("the Main Admin can add a personal picture of their own", async () => {
    loginAs(w.adminId);
    const res = await post(await png());
    expect(res.status).toBe(200);
    expect(await storedCount()).toBe(1);
    expect(await pictureOf(w.adminId)).not.toBeNull();
  });

  it("a person id sent in the form is ignored: the session user's picture changes, nobody else's", async () => {
    loginAs(w.alice);
    expect((await post(await png(), "me.png", {}, { user_id: String(w.bob), userId: String(w.bob), id: String(w.bob) })).status).toBe(200);
    expect(await pictureOf(w.alice)).not.toBeNull();
    expect(await pictureOf(w.bob)).toBeNull();
    // the remove action takes no id at all
    resetRequest();
    loginAs(w.bob);
    await post(await png());
    resetRequest();
    loginAs(w.alice);
    await profileActions.removeMyPictureAction();
    expect(await pictureOf(w.alice)).toBeNull();
    expect(await pictureOf(w.bob)).not.toBeNull();
  });
});

describe("(c) upload refusals save nothing", () => {
  beforeEach(() => loginAs(w.alice));

  const refused = async (make: () => Promise<Response>, ...statuses: number[]) => {
    const res = await make();
    expect(statuses).toContain(res.status);
    expect(await storedCount()).toBe(0);
    expect(await pictureOf(w.alice)).toBeNull();
  };

  it("SVG, GIF, HTML renamed .jpg and text are refused", async () => {
    await refused(() => post(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'), "a.svg"), 400);
    await refused(async () => post(await gif(), "a.png"), 400);
    await refused(() => post(Buffer.from("<!doctype html><script>alert(1)</script>"), "a.jpg"), 400);
    await refused(() => post(Buffer.from("plain text"), "a.png"), 400);
  });

  it("a picture over 1 MB is refused", async () => {
    const big = Buffer.concat([await png(), Buffer.alloc(1024 * 1024 + 10)]);
    await refused(() => post(big), 413, 400);
  });

  it("a request announcing more than about 1.2 MB is refused before it is read (413)", async () => {
    await refused(async () => post(await png(), "a.png", { "content-length": String(2 * 1024 * 1024) }), 413);
  });

  it("a cross-origin POST is refused with 403", async () => {
    await refused(async () => post(await png(), "a.png", { origin: "https://evil.example", host: "school.example" }), 403);
    expect((await post(await png(), "a.png", { origin: "https://school.example", host: "school.example" })).status).toBe(200);
  });

  it("an empty request or a missing file is refused", async () => {
    await refused(() => avatarPost(new Request("http://localhost/profile/avatar", { method: "POST", body: new FormData() })), 400);
  });
});

describe("(d) the Privacy page is public", () => {
  it("renders without a login and talks about pictures, who sees them and the AI", async () => {
    logout();
    const r = await outcome(() => PrivacyPage());
    expect(r.kind).toBe("ok");
    const text = flattenTree((r as { value: unknown }).value);
    expect(text).toMatch(/picture/i);
    expect(text).toMatch(/Other students cannot see it/);
    expect(text).toMatch(/Anthropic/);
    expect(text).toMatch(/Main Admin/);
  });
});

describe("(e) Personalize: the new fields are clamped on the server, and only the Hakimov may use them", () => {
  it("hostile values never get through", async () => {
    loginAs(w.adminId);
    const res = await personalizeActions.savePersonalizeAction(
      {},
      saveForm({ studentLogo: "<script>", teacherLogo: "javascript:1", personalMaster: "on", personalStudents: "yes", personalTeachers: "on" }),
    );
    expect(res.done).toBeTruthy();
    const s = await getSiteSettings();
    expect(s.studentLogo).toBe("icon-1");
    expect(s.teacherLogo).toBe("icon-1");
    expect(s.personalPicturesStudents).toBe(false); // only the exact word "on" counts
    expect(s.personalPicturesTeachers).toBe(true);
  });

  it("the master switch off forces both role switches off, and a missing master does the same", async () => {
    loginAs(w.adminId);
    await personalizeActions.savePersonalizeAction({}, saveForm({ personalStudents: "on", personalTeachers: "on" }));
    const s = await getSiteSettings();
    expect(s.personalPicturesStudents).toBe(false);
    expect(s.personalPicturesTeachers).toBe(false);
  });

  it("an image id in the form is ignored (ids only come from the upload route)", async () => {
    loginAs(w.adminId);
    await personalizeActions.savePersonalizeAction({}, saveForm({ studentLogo: "upload", studentLogoImageId: "999" }));
    const s = await getSiteSettings();
    expect(s.studentLogoImageId).toBeNull();
    expect(s.studentLogo).toBe("icon-1");
  });

  it("only the Hakimov can upload a role logo; it is used straight away", async () => {
    for (const become of [() => logout(), () => loginAs(w.alice), () => loginAs(teacherId), () => loginAs(pendingId)]) {
      resetRequest();
      become();
      expect((await outcome(async () => roleLogoPost("student_logo", await png()))).kind).not.toBe("ok");
    }
    expect(Number((await w.rows("SELECT count(*)::int AS n FROM site_images WHERE kind = 'student_logo'"))[0].n)).toBe(0);
    resetRequest();
    loginAs(w.adminId);
    const res = await roleLogoPost("student_logo", await png());
    expect(res.status).toBe(200);
    const { id } = await res.json();
    expect(await getSiteSettings()).toMatchObject({ studentLogo: "upload", studentLogoImageId: id });
  });

  it("a role logo over 1 MB, or announced as bigger, is refused; SVG is refused", async () => {
    loginAs(w.adminId);
    const big = Buffer.concat([await png(), Buffer.alloc(1024 * 1024 + 10)]);
    expect([400, 413]).toContain((await roleLogoPost("teacher_logo", big)).status);
    expect((await roleLogoPost("teacher_logo", await png(), { "content-length": String(2 * 1024 * 1024) })).status).toBe(413);
    expect((await roleLogoPost("teacher_logo", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).status).toBe(400);
    expect((await roleLogoPost("toString", await png())).status).toBe(400);
    expect(Number((await w.rows("SELECT count(*)::int AS n FROM site_images WHERE kind = 'teacher_logo'"))[0].n)).toBe(0);
  });
});

describe("(f) the Main Admin can remove anyone's picture", () => {
  const withPicture = async () => {
    loginAs(w.alice);
    expect((await post(await png())).status).toBe(200);
    resetRequest();
  };

  it("works for the Main Admin", async () => {
    await withPicture();
    loginAs(w.adminId);
    await avatarActions.removeAvatarAdminAction(form({ user_id: String(w.alice) }));
    expect(await pictureOf(w.alice)).toBeNull();
    expect(await storedCount()).toBe(0);
  });

  it("is refused for a teacher, a student and a visitor, and the picture stays", async () => {
    for (const become of [() => logout(), () => loginAs(w.bob), () => loginAs(teacherId)]) {
      await withPicture();
      become();
      expect((await outcome(() => avatarActions.removeAvatarAdminAction(form({ user_id: String(w.alice) })))).kind).not.toBe("ok");
      expect(await pictureOf(w.alice)).not.toBeNull();
      resetRequest();
    }
  });

  it("a made-up id changes nothing and does not crash", async () => {
    await withPicture();
    loginAs(w.adminId);
    await avatarActions.removeAvatarAdminAction(form({ user_id: "abc" }));
    await avatarActions.removeAvatarAdminAction(form({ user_id: "999999" }));
    expect(await pictureOf(w.alice)).not.toBeNull();
  });
});
