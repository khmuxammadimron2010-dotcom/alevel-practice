// Security fixes around Google sign-in and teacher sign-up (in-memory Postgres, Google MOCKED; nothing real is contacted):
//  1. "pre-hijack": someone registers with a victim's email and a password of their own. When the real owner later signs in with
//     Google (verified email), the account is linked AND the old password + every old cookie stop working.
//  2. The admin is still never linked; a second Google login clears nothing again; Google-only accounts cannot password-login.
//  3. /admin/teachers shows "email verified by Google" / "email NOT verified" per teacher, and approving an unverified one warns.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>(), headers: {} as Record<string, string> }));
vi.mock("@/components/Avatar", async () => (await import("./helpers/sync-avatar")).syncAvatarModule());
vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("@/lib/google/keys", async () => {
  const { localKeys } = await import("./helpers/fake-google");
  return { googleKeys: () => localKeys };
});
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name) as string } : undefined),
    set: (name: string, value: string, options: { maxAge?: number } = {}) => {
      if (value === "" || options.maxAge === 0) jar.cookies.delete(name);
      else jar.cookies.set(name, value);
    },
    delete: (name: string) => jar.cookies.delete(name),
  }),
  headers: async () => new Headers(jar.headers),
}));
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { outcome, seedWorld, type World } from "./security/env";
import { CLIENT_ID, signIdToken } from "./helpers/fake-google";
import { loginAction, registerAction } from "@/app/actions/auth";
import { googleLoginAction } from "@/app/actions/google";
import { getCurrentUser } from "@/lib/auth";
import { env } from "@/lib/env";
import { createSessionToken } from "@/lib/session-token";

const ROOT = path.resolve(__dirname, "..");
let w: World;
const CODE = "red-team-class-code";
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

// --- the fake Google token endpoint (same idea as tests/google-signin.test.ts) -------------------------------------------------
let nextIdToken: ((nonce: string) => Promise<string>) | null = null;
let lastNonce = "";
let lastChallenge = "";
const realFetch = globalThis.fetch;

beforeAll(async () => {
  w = await seedWorld();
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    if (String(url) !== "https://oauth2.googleapis.com/token") throw new Error(`the test tried to reach ${String(url)}`);
    const body = new URLSearchParams(String(init?.body));
    const challenge = crypto.createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url");
    if (challenge !== lastChallenge) return Response.json({ error: "invalid_grant" }, { status: 400 });
    return Response.json({ id_token: await (nextIdToken as (nonce: string) => Promise<string>)(lastNonce), access_token: "unused", token_type: "Bearer" });
  });
}, 60_000);
afterAll(() => vi.stubGlobal("fetch", realFetch));

let ipCounter = 10;
const freshIp = () => `198.51.100.${ipCounter++}`;
beforeEach(() => {
  jar.cookies.clear();
  jar.headers = { "x-forwarded-for": freshIp() };
  process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
  process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
  process.env.APP_URL = "http://localhost:3000/";
  delete process.env.GOOGLE_ALLOWED_DOMAINS;
});

/** A complete "Continue with Google" login for this Google account; returns where the browser was sent. */
async function googleLogin(token: { sub: string; email: string }): Promise<string> {
  const start = await outcome(() => googleLoginAction());
  if (start.kind !== "redirect") throw new Error("expected a redirect to Google");
  const params = new URL(start.to).searchParams;
  lastNonce = params.get("nonce") ?? "";
  lastChallenge = params.get("code_challenge") ?? "";
  nextIdToken = (nonce) => signIdToken({ ...token, nonce });
  const { GET } = await import("@/app/auth/google/callback/route");
  const r = await outcome(() => GET(new Request(`http://localhost:3000/auth/google/callback?${new URLSearchParams({ code: "auth-code", state: params.get("state") ?? "" })}`)));
  if (r.kind !== "redirect") throw new Error(`expected a redirect, got ${JSON.stringify(r)}`);
  return r.to;
}

/** Password login; true when the browser now holds a working session. */
async function passwordLogin(email: string, password: string): Promise<boolean> {
  jar.headers = { "x-forwarded-for": freshIp() };
  jar.cookies.clear();
  await outcome(() => loginAction({}, form({ email, password })));
  return (await getCurrentUser()) !== null;
}

const userRow = async (email: string) => (await w.rows("SELECT id, google_sub, password_hash, session_version FROM users WHERE email = $1", [email]))[0];

// =====================================================================================================================
describe("pre-hijack: linking Google to an account somebody else created", () => {
  it("the old password and the old cookie stop working after the FIRST Google link, and the owner gets a working Google session", async () => {
    // Mallory registers as a student with Carol's email and a password of her own, and keeps her cookie.
    const reg = await outcome(() => registerAction({}, form({ name: "Carol", email: "carol@redteam.test", password: "mallory-owns-this-2", code: CODE, classId: String(w.classA) })));
    expect(reg.kind).toBe("redirect");
    const malloryCookie = jar.cookies.get("session") as string;
    expect(await getCurrentUser()).not.toBeNull(); // the cookie works today ...
    const before = await userRow("carol@redteam.test");
    expect(before.password_hash).not.toBeNull();

    // Carol signs in with Google (verified email).
    jar.cookies.clear();
    expect(await googleLogin({ sub: "g-carol", email: "carol@redteam.test" })).toBe("/dashboard");
    const carolCookie = jar.cookies.get("session") as string;
    expect((await getCurrentUser())?.email).toBe("carol@redteam.test"); // Carol herself is in
    const after = await userRow("carol@redteam.test");
    expect(after.google_sub).toBe("g-carol");
    expect(after.password_hash).toBeNull(); // Google-only now
    expect(after.session_version).toBe((before.session_version as number) + 1);

    // Mallory's cookie and password are dead.
    jar.cookies.clear();
    jar.cookies.set("session", malloryCookie);
    expect(await getCurrentUser()).toBeNull();
    expect(await passwordLogin("carol@redteam.test", "mallory-owns-this-2")).toBe(false);

    // Carol's own new cookie still works.
    jar.cookies.clear();
    jar.cookies.set("session", carolCookie);
    expect((await getCurrentUser())?.email).toBe("carol@redteam.test");
  });

  it("a second login with the same Google id clears nothing again (the version does not move, the earlier Google cookie keeps working)", async () => {
    const first = await userRow("carol@redteam.test");
    jar.cookies.clear();
    expect(await googleLogin({ sub: "g-carol", email: "carol@redteam.test" })).toBe("/dashboard");
    const again = await userRow("carol@redteam.test");
    expect(again.session_version).toBe(first.session_version);
    expect(again.password_hash).toBeNull();
    expect(again.google_sub).toBe("g-carol");
    expect((await getCurrentUser())?.email).toBe("carol@redteam.test");
  });

  it("a pending 'must choose a new password' step does not trap the owner (they could never finish it without a password)", async () => {
    await w.rows("UPDATE users SET must_change_password = true WHERE id = $1", [w.alice]);
    expect(await googleLogin({ sub: "g-alice", email: "alice@redteam.test" })).toBe("/dashboard");
    expect((await w.rows("SELECT must_change_password FROM users WHERE id = $1", [w.alice]))[0].must_change_password).toBe(false);
  });

  it("the Hakimov is still never linked, and keeps the password and the session (nothing is cleared)", async () => {
    const adminEmail = process.env.ADMIN_EMAIL as string;
    await w.rows("UPDATE users SET password_hash = 'keep-me' WHERE id = $1", [w.adminId]);
    const before = await userRow(adminEmail);
    expect(await googleLogin({ sub: "g-admin", email: adminEmail })).toBe("/login?google=admin");
    expect(await getCurrentUser()).toBeNull();
    const after = await userRow(adminEmail);
    expect(after.google_sub).toBeNull();
    expect(after.password_hash).toBe("keep-me");
    expect(after.session_version).toBe(before.session_version);
  });

  it("a DIFFERENT Google id on an already linked account refuses, and nothing about the account changes", async () => {
    const before = await userRow("carol@redteam.test");
    expect(await googleLogin({ sub: "g-impostor", email: "carol@redteam.test" })).toBe("/login?google=mismatch");
    expect(await getCurrentUser()).toBeNull();
    expect(await userRow("carol@redteam.test")).toEqual(before);
  });

  it("Google-only accounts still cannot log in with a password", async () => {
    for (const pw of ["mallory-owns-this-2", "password", ""]) expect(await passwordLogin("carol@redteam.test", pw)).toBe(false);
  });
});

// =====================================================================================================================
describe("/admin/teachers: is the teacher's email proved?", () => {
  it("shows 'email verified by Google' for a Google teacher and 'email NOT verified' for a password teacher", async () => {
    await w.rows(
      "INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ('pw.teacher@redteam.test', 'Pat Password', 'x', 'teacher', 'pending')",
    );
    await w.rows(
      "INSERT INTO users (email, name, password_hash, google_sub, role, teacher_status, email_verified_at) VALUES ('g.teacher@redteam.test', 'Gina Google', NULL, 'g-gina', 'teacher', 'pending', now())",
    );
    // the Hakimov's own session cookie, made the same way the site makes it
    const adminVersion = (await w.rows("SELECT session_version FROM users WHERE id = $1", [w.adminId]))[0].session_version as number;
    jar.cookies.set("session", createSessionToken(w.adminId, adminVersion, env.sessionSecret));
    const { default: TeachersPage } = await import("@/app/admin/teachers/page");
    const r = await outcome(() => TeachersPage());
    if (r.kind !== "ok") throw new Error(`the page did not render: ${JSON.stringify(r)}`);
    const html = renderToStaticMarkup(r.value as React.ReactElement);
    const rowOf = (email: string) => html.split("<tr").find((row) => row.includes(email)) ?? "";
    expect(rowOf("g.teacher@redteam.test")).toContain("email verified by Google");
    expect(rowOf("g.teacher@redteam.test")).not.toContain("email NOT verified");
    expect(rowOf("pw.teacher@redteam.test")).toContain("email NOT verified");
    expect(rowOf("pw.teacher@redteam.test")).not.toContain("email verified by Google");
  });

  it("the Approve button warns about an unverified email in its confirm step (and only warns: the action is unchanged)", () => {
    const forms = fs.readFileSync(path.join(ROOT, "app/admin/teachers/TeacherForms.tsx"), "utf8");
    const page = fs.readFileSync(path.join(ROOT, "app/admin/teachers/page.tsx"), "utf8");
    expect(forms).toMatch(/NOT been verified/);
    expect(forms).toMatch(/kind === "approve" && !emailVerified \? UNVERIFIED_APPROVE/);
    // both places that approve (the waiting list and "Approve again") pass the verified flag from the database
    expect(page.match(/kind="approve"[^>]*emailVerified=\{t\.emailVerified\}/g)?.length).toBe(2);
    expect(page).toMatch(/await requireAdmin\(\)/);
    expect(fs.readFileSync(path.join(ROOT, "app/actions/teachers.ts"), "utf8")).not.toMatch(/google_sub|usesGoogle/); // approval is not blocked
  });
});
