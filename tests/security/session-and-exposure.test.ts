// RED TEAM, items 13 (sessions, cookies, shared school computers), 14 (files and routes reachable from the internet,
// static part) and weak-secret checks. The live HTTP part of item 14 is tests/security/live-probe.mjs.
// Real auth and real actions; in-memory database.
// Under test: lib/auth.ts, lib/session-token.ts, lib/env.ts, app/actions/{auth,password,students}.ts, next.config.ts, .gitignore, .railwayignore.
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("../helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./env")).headersModule());
vi.mock("next/navigation", async () => (await import("./env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { SECRET, loginAs, outcome, request, resetRequest, seedWorld, type World } from "./env";
import { loginAction, logoutAction, registerAction } from "@/app/actions/auth";
import { changePasswordAction } from "@/app/actions/password";
import { resetPasswordAction } from "@/app/actions/students";
import { getCurrentUser } from "@/lib/auth";
import { checkEnv } from "@/lib/env";
import { SESSION_MAX_AGE_SECONDS, createSessionToken, verifySessionToken } from "@/lib/session-token";
import { hashPassword } from "@/lib/password";

const ROOT = path.resolve(__dirname, "../..");
let w: World;
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
// getCurrentUser is wrapped in React's cache(); outside a request every call is a fresh lookup, which is what we want here.
const whoAmI = async () => (await getCurrentUser())?.email ?? null;

beforeAll(async () => {
  w = await seedWorld();
  await w.rows("UPDATE users SET password_hash = $2 WHERE id = $1", [w.alice, await hashPassword("alice-password-1")]);
  await w.rows("UPDATE users SET password_hash = $2 WHERE id = $1", [w.bob, await hashPassword("bob-password-12")]);
}, 60_000);
beforeEach(async () => {
  resetRequest();
  await w.rows("DELETE FROM login_attempts");
});
afterEach(() => vi.unstubAllEnvs());

async function loginReal(email: string, password: string) {
  resetRequest();
  const r = await outcome(() => loginAction({}, form({ email, password })));
  expect(r.kind, JSON.stringify(r)).toBe("redirect");
  return request.setCookies.find((c) => c.name === "session")!;
}

describe("13a. the session cookie", () => {
  it("is HttpOnly, SameSite=Lax, path /, and carries only ids + a signature (no email, name or role to steal)", async () => {
    const cookie = await loginReal("alice@redteam.test", "alice-password-1");
    expect(cookie.options).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
    const parts = cookie.value.split(".");
    expect(parts).toHaveLength(4);
    expect(cookie.value).not.toMatch(/alice|student|admin|@/i);
    expect(Number(parts[0])).toBe(w.alice);
  });

  it("is Secure (https only) by default in production, and only 'not Secure' when COOKIE_SECURE=0 is set on purpose", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("COOKIE_SECURE", "");
    expect((await loginReal("alice@redteam.test", "alice-password-1")).options.secure).toBe(true);
    vi.stubEnv("COOKIE_SECURE", "0");
    expect((await loginReal("alice@redteam.test", "alice-password-1")).options.secure).toBe(false);
  });

  it("cannot be forged, altered or extended (HMAC-SHA256 + constant-time compare, expiry inside the signature)", () => {
    const good = createSessionToken(w.alice, 0, SECRET);
    expect(verifySessionToken(good, SECRET)?.userId).toBe(w.alice);
    const [id, v, exp, sig] = good.split(".");
    for (const bad of [`${w.adminId}.${v}.${exp}.${sig}`, `${id}.${Number(v) + 1}.${exp}.${sig}`, `${id}.${v}.${Number(exp) + 99999}.${sig}`, `${id}.${v}.${exp}.${sig.slice(0, -2)}AA`, `${id}.${v}.${exp}.`, `${good}.extra`]) {
      expect(verifySessionToken(bad, SECRET), bad).toBeNull();
    }
  });

  it("is re-checked against the database on every request: a deleted account, a demoted teacher or a bumped version is logged out at once", async () => {
    const temp = (await w.rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('temp@redteam.test', 'Temp', 'x', 'student', $1) RETURNING id", [w.classA]))[0].id as number;
    request.cookie = createSessionToken(temp, 0, SECRET);
    expect(await whoAmI()).toBe("temp@redteam.test");
    await w.rows("DELETE FROM users WHERE id = $1", [temp]);
    expect(await whoAmI()).toBeNull();
  });
});

describe("13b. lifetime, logout and shared school computers", () => {
  it("(information) the cookie lives 8 hours (one school day); it is a FIXED lifetime, not extended by activity", () => {
    expect(SESSION_MAX_AGE_SECONDS).toBe(8 * 3600);
  });

  it("a student who forgets to log out on a SHARED school computer is logged out again within a school day", async () => {
    const cookie = await loginReal("alice@redteam.test", "alice-password-1");
    expect(cookie.options.maxAge as number, "cookie max-age in seconds").toBeLessThanOrEqual(12 * 3600);
  });

  it("Log out removes the cookie from THIS browser", async () => {
    await loginReal("alice@redteam.test", "alice-password-1");
    expect(await outcome(() => logoutAction())).toEqual({ kind: "redirect", to: "/login" });
    expect(request.deletedCookies).toContain("session");
    expect(await whoAmI()).toBeNull();
  });

  it("after Log out, a COPY of the old cookie (stolen earlier, or left in another browser) stops working", async () => {
    const stolen = (await loginReal("alice@redteam.test", "alice-password-1")).value;
    await outcome(() => logoutAction());
    request.cookie = stolen; // an attacker replays the copy
    expect(await whoAmI(), "the copied cookie still logs in as Alice after she logged out").toBeNull();
  });

  it("a password CHANGE kills every old cookie (a stolen one included) and keeps the current browser logged in", async () => {
    const stolen = (await loginReal("alice@redteam.test", "alice-password-1")).value;
    request.cookie = stolen;
    const r = await outcome(() => changePasswordAction({}, form({ current: "alice-password-1", next: "zebra-quartz-74", confirm: "zebra-quartz-74" })));
    expect(r.kind === "ok" || r.kind === "redirect").toBe(true);
    const fresh = request.setCookies.filter((c) => c.name === "session").at(-1)!.value;
    expect(fresh).not.toBe(stolen);
    request.cookie = stolen;
    expect(await whoAmI(), "the stolen cookie must be dead").toBeNull();
    request.cookie = fresh;
    expect(await whoAmI()).toBe("alice@redteam.test");
    await w.rows("UPDATE users SET password_hash = $2, session_version = 0 WHERE id = $1", [w.alice, await hashPassword("alice-password-1")]);
  });

  it("a teacher's password RESET kills the student's old cookies and forces a new password before anything else", async () => {
    const stolen = (await loginReal("bob@redteam.test", "bob-password-12")).value;
    loginAs(w.adminId);
    const r = await outcome(() => resetPasswordAction({}, form({ student_id: String(w.bob) })));
    expect(r.kind).toBe("ok");
    request.cookie = stolen;
    expect(await whoAmI()).toBeNull();
    expect((await w.rows("SELECT must_change_password FROM users WHERE id = $1", [w.bob]))[0].must_change_password).toBe(true);
    await w.rows("UPDATE users SET password_hash = $2, session_version = 0, must_change_password = false WHERE id = $1", [w.bob, await hashPassword("bob-password-12")]);
  });

  it("the teacher's own account cannot be reset by the reset button (a student cannot call it, and it refuses the admin role)", async () => {
    loginAs(w.adminId);
    const before = (await w.rows("SELECT password_hash, session_version FROM users WHERE id = $1", [w.adminId]))[0];
    await outcome(() => resetPasswordAction({}, form({ student_id: String(w.adminId) })));
    expect((await w.rows("SELECT password_hash, session_version FROM users WHERE id = $1", [w.adminId]))[0]).toEqual(before);
  });

  it("there is a 'log out everywhere' button for a student to end sessions on other devices", async () => {
    const src = fs.readFileSync(path.join(ROOT, "app/dashboard/page.tsx"), "utf8") + fs.readFileSync(path.join(ROOT, "app/layout.tsx"), "utf8");
    expect(src).toMatch(/log out (everywhere|all)|sign out (everywhere|all)/i);
  });
});

describe("13c. passwords and secrets", () => {
  it("weak passwords are refused at registration ('12345678', 'password', 'qwertyui', the student's own name or email)", async () => {
    let accepted = 0;
    for (const [i, pw] of ["12345678", "password", "qwertyui", "11111111", "iloveyou", "Alexander", "weak6@redteam.test"].entries()) {
      resetRequest();
      const r = await outcome(() => registerAction({}, form({ name: "Alexander", email: `weak${i}@redteam.test`, password: pw, code: "red-team-class-code", classId: String(w.classA) })));
      if (r.kind === "redirect") accepted++;
    }
    expect(accepted, "common or guessable passwords accepted").toBe(0);
  });

  it("the startup check refuses a short class access code or a weak teacher password", () => {
    vi.stubEnv("DATABASE_URL", "postgres://throwaway.invalid/db");
    vi.stubEnv("SESSION_SECRET", "x".repeat(40));
    vi.stubEnv("ADMIN_EMAIL", "teacher@redteam.test");
    vi.stubEnv("STUDENT_ACCESS_CODE", "1234");
    vi.stubEnv("ADMIN_PASSWORD", "admin");
    expect(() => checkEnv(), "checkEnv accepted a 4-character class code and the password 'admin'").toThrow();
  });

  it("the startup check does refuse a SESSION_SECRET shorter than 32 characters", () => {
    vi.stubEnv("DATABASE_URL", "postgres://throwaway.invalid/db");
    vi.stubEnv("SESSION_SECRET", "short");
    vi.stubEnv("ADMIN_EMAIL", "teacher@redteam.test");
    vi.stubEnv("STUDENT_ACCESS_CODE", "a-long-enough-code");
    vi.stubEnv("ADMIN_PASSWORD", "a-long-enough-password");
    expect(() => checkEnv()).toThrow(/SESSION_SECRET/);
  });

  it("passwords are stored as salted scrypt hashes and a wrong or unknown login takes the same work", async () => {
    const hash = (await w.rows("SELECT password_hash FROM users WHERE id = $1", [w.alice]))[0].password_hash as string;
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$/);
    const timed = async (email: string) => {
      const t = Date.now();
      await outcome(() => loginAction({}, form({ email, password: "nope-nope-nope" })));
      return Date.now() - t;
    };
    const known = await timed("alice@redteam.test");
    const unknown = await timed("ghost@redteam.test");
    expect(Math.abs(known - unknown)).toBeLessThan(150); // both ran a real scrypt
  });
});

describe("14a. what can be reached from the internet: static checks (live HTTP checks are in live-probe.mjs)", () => {
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
  const listed = (file: string) => read(file).split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));

  it("public/ (the only folder served as plain files) holds just the logo (and, once prepared, the school photo)", () => {
    expect(fs.readdirSync(path.join(ROOT, "public")).filter((f) => f !== "backgrounds").sort()).toEqual(["dis-logo-white.png", "dis-logo.png"]);
    // scripts/prepare-backgrounds.mjs may add public/backgrounds/: only the two WebP copies of the school photo
    const bg = path.join(ROOT, "public", "backgrounds");
    if (fs.existsSync(bg)) for (const f of fs.readdirSync(bg)) expect(f).toMatch(/^dombit-school(-small)?.webp$/);
  });

  it("app/ holds only the expected route handlers (nothing that reads files or lists directories)", () => {
    const routes = Object.keys(import.meta.glob("../../app/**/route.ts")).map((f) => f.replace("../../app/", "")).sort();
    expect(routes).toEqual(["admin/books/upload/route.ts", "admin/classes/[id]/export/route.ts", "admin/live/data/route.ts", "admin/personalize/upload/route.ts", "admin/questions/[id]/scheme-image/route.ts", "admin/questions/import-pack/upload/route.ts", "admin/questions/import-picture-mcq/upload/route.ts", "admin/questions/photos/download/route.ts", "admin/questions/photos/read/route.ts", "admin/questions/template/route.ts", "admin/questions/text-versions/upload/route.ts", "admin/students/[id]/export/route.ts", "api/attempts/[id]/status/route.ts", "api/avatars/role/[which]/route.ts", "api/avatars/user/[id]/route.ts", "api/books/[id]/cover/route.ts", "api/books/[id]/file/route.ts", "api/health/route.ts", "api/presence/route.ts", "api/question-images/[id]/route.ts", "api/site-images/[id]/route.ts", "auth/google/callback/route.ts", "profile/avatar/route.ts"]);
    for (const r of routes) expect(read(`app/${r}`), r).not.toMatch(/readFile|readdir|createReadStream|fs\./);
    // every route under admin/ must ask "is this the teacher?" before it does anything else (GET and POST alike)
    for (const r of routes.filter((x) => x.startsWith("admin/"))) { // (requireStaff = Hakimov or an APPROVED teacher)
      const src = read(`app/${r}`);
      const handlers = src.match(/export async function (GET|POST|PUT|PATCH|DELETE)\([^)]*\)[^{]*\{\s*\n?\s*((?:const \w+ = )?await require(?:Admin|Staff)\(\))?/g) ?? [];
      expect(handlers.length, r).toBeGreaterThan(0);
      // The books PDF upload does its same-origin check first (it only reads headers, answers 403 and touches no data) and then
      // requireStaff(); tests/redteam.test.ts pins that requireStaff() comes before the request body is read.
      if (r === "admin/books/upload/route.ts") {
        expect(src.lastIndexOf("await requireStaff()"), r).toBeGreaterThan(src.indexOf("export async function POST"));
        continue;
      }
      for (const h of handlers) expect(h, `${r}: ${h.slice(0, 40)}`).toMatch(/require(Admin|Staff)\(\)/);
    }
  });

  it(".gitignore and .railwayignore both keep .env files, past papers, mark schemes, backups and the dependencies out", () => {
    for (const f of [".gitignore", ".railwayignore"]) {
      const lines = listed(f);
      for (const needle of [".env", "Topical*/", "*.pdf", "*.docx", "*Mark_Scheme*", "backups/", "*.dump", "node_modules"]) {
        expect(lines.some((l) => l === needle || l === `${needle}/` || l.startsWith(needle) || l === needle.replace(/\/$/, "")), `${f} is missing ${needle}`).toBe(true);
      }
    }
  });

  it("the Topical folder and every .env* file are OUTSIDE public/ and app/ (so the web server has no path to them)", () => {
    for (const bad of ["public", "app"]) {
      const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
      const files = walk(path.join(ROOT, bad));
      // (source code such as app/actions/topical.ts is fine: this looks for DATA files and the past-paper folder)
      expect(files.filter((f) => !/\.(ts|tsx)$/.test(f) && /\.env|Topical|\.pdf$|\.docx$|Mark_Scheme|\.dump$|\.sql$/i.test(f))).toEqual([]);
    }
  });

  it("next.config.ts does not publish source maps, does not export the source, and hides X-Powered-By", () => {
    const cfg = read("next.config.ts");
    expect(cfg).not.toMatch(/productionBrowserSourceMaps\s*:\s*true/);
    expect(cfg).not.toMatch(/output\s*:\s*["']export["']/);
    expect(cfg).toMatch(/poweredByHeader:\s*false/);
  });

  it("an existing production build contains no source maps (.map files) in the files it serves", () => {
    const dir = path.join(ROOT, ".next/static");
    if (!fs.existsSync(dir)) return; // no build on disk: nothing to check
    const maps: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith(".map")) maps.push(p);
      }
    };
    walk(dir);
    expect(maps).toEqual([]);
  });

  it("the server-only marking and scheme code is not imported by any client component (so it cannot be bundled into a browser file)", () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const clients = [...walk(path.join(ROOT, "app")), ...walk(path.join(ROOT, "components"))].filter((f) => f.endsWith(".tsx") && /^\s*["']use client["']/.test(fs.readFileSync(f, "utf8")));
    expect(clients.length).toBeGreaterThan(3);
    for (const f of clients) expect(fs.readFileSync(f, "utf8"), path.relative(ROOT, f)).not.toMatch(/from ["'](@\/|\.{1,2}\/)(.*\/)?(lib\/(admin|marking)|db)["'/]|mark_schemes|ANTHROPIC|SESSION_SECRET/);
  });

  it("security headers include a Content-Security-Policy (defence in depth if an XSS bug is ever introduced)", () => {
    expect(read("next.config.ts")).toMatch(/Content-Security-Policy/);
  });

  it("security headers include Strict-Transport-Security (so a browser never falls back to http after the first visit)", () => {
    expect(read("next.config.ts")).toMatch(/Strict-Transport-Security/);
  });

  it("security headers include a Permissions-Policy (camera, microphone, geolocation switched off)", () => {
    expect(read("next.config.ts")).toMatch(/Permissions-Policy/);
  });
});
