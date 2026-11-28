// "Continue with Google", with Google MOCKED (nothing here talks to the real Google):
//  - a fake key pair signs the ID tokens, a stubbed fetch plays Google's token endpoint
//  - everything else is REAL: the actions, the callback route, lib/google/oauth.ts (signature, issuer, audience, expiry, nonce,
//    email_verified, allowed domains), the state table, PKCE, our session cookie, on an in-memory Postgres
import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>(), headers: {} as Record<string, string> }));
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
import { CLIENT_ID, signIdToken, type TokenOptions } from "./helpers/fake-google";
import { loginAction } from "@/app/actions/auth";
import { googleLoginAction, googleRegisterAction } from "@/app/actions/google";
import { changePasswordAction } from "@/app/actions/password";
import { getCurrentUser } from "@/lib/auth";
import { domainAllowed } from "@/lib/google/oauth";
import { env } from "@/lib/env";

let w: World;
const CODE = "red-team-class-code";
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

// --- the fake Google token endpoint -----------------------------------------------------------------------------------------
type TokenCall = { url: string; body: URLSearchParams };
let tokenCalls: TokenCall[] = [];
let nextIdToken: ((nonce: string) => Promise<string>) | null = null;
let lastNonce = "";
let lastChallenge = "";
const realFetch = globalThis.fetch;

beforeAll(async () => {
  w = await seedWorld();
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    if (String(url) !== "https://oauth2.googleapis.com/token") throw new Error(`the test tried to reach ${String(url)}`);
    const body = new URLSearchParams(String(init?.body));
    tokenCalls.push({ url: String(url), body });
    // Real Google checks PKCE: the verifier we send must hash to the challenge we sent at the start.
    const challenge = crypto.createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url");
    if (challenge !== lastChallenge || body.get("client_id") !== CLIENT_ID || body.get("grant_type") !== "authorization_code") return Response.json({ error: "invalid_grant" }, { status: 400 });
    return Response.json({ id_token: await (nextIdToken as (nonce: string) => Promise<string>)(lastNonce), access_token: "unused", token_type: "Bearer" });
  });
}, 60_000);
afterAll(() => vi.stubGlobal("fetch", realFetch));

let ipCounter = 50;
beforeEach(() => {
  jar.cookies.clear();
  jar.headers = { "x-forwarded-for": `198.51.100.${ipCounter++}` };
  tokenCalls = [];
  nextIdToken = null;
  process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
  process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
  process.env.APP_URL = "http://localhost:3000/";
  delete process.env.GOOGLE_ALLOWED_DOMAINS;
});

/** Press "Continue with Google": returns Google's address (with state, nonce, PKCE challenge) the browser is sent to. */
async function startLogin() {
  const r = await outcome(() => googleLoginAction());
  if (r.kind !== "redirect") throw new Error(`expected a redirect, got ${JSON.stringify(r)}`);
  return capture(r.to);
}
async function startRegister(fields: Record<string, string>) {
  const r = await outcome(() => googleRegisterAction({}, form(fields)));
  return r.kind === "redirect" ? capture(r.to) : r;
}
function capture(to: string) {
  const url = new URL(to);
  const p = url.searchParams;
  lastNonce = p.get("nonce") ?? "";
  lastChallenge = p.get("code_challenge") ?? "";
  return { url, state: p.get("state") ?? "", params: p };
}

/** Google sends the person back to our callback. Returns where they were sent (and the browser's session afterwards). */
async function comeBack(query: Record<string, string>, token?: Omit<TokenOptions, "nonce">) {
  if (token) nextIdToken = (nonce) => signIdToken({ ...token, nonce: token.omit?.includes("nonce") ? nonce : (token as { nonce?: string }).nonce ?? nonce });
  const { GET } = await import("@/app/auth/google/callback/route");
  const r = await outcome(() => GET(new Request(`http://localhost:3000/auth/google/callback?${new URLSearchParams(query)}`)));
  if (r.kind !== "redirect") throw new Error(`expected a redirect, got ${JSON.stringify(r)}`);
  return r.to;
}
const whoAmI = async () => (await getCurrentUser())?.email ?? null;
const googleSubOf = async (email: string) => (await w.rows("SELECT google_sub FROM users WHERE email = $1", [email]))[0]?.google_sub ?? null;
const userCount = async () => (await w.rows("SELECT count(*)::int AS n FROM users"))[0].n as number;
const stateRows = async () => (await w.rows("SELECT count(*)::int AS n FROM oauth_states"))[0].n as number;

/** A complete, valid login for `email` (so tests that attack one step start from a working flow). */
async function loginWith(token: Omit<TokenOptions, "nonce">, tweak?: (start: Awaited<ReturnType<typeof startLogin>>) => Record<string, string>) {
  const start = await startLogin();
  const query = tweak ? tweak(start) : { code: "auth-code", state: start.state };
  return comeBack(query, token);
}

// =====================================================================================================================
describe("the Google address the browser is sent to", () => {
  it("is a standard authorization-code request with state, nonce and PKCE (S256), and the redirect address comes from APP_URL", async () => {
    const { url, params } = await startLogin();
    expect(`${url.origin}${url.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(params.get("client_id")).toBe(CLIENT_ID);
    expect(params.get("redirect_uri")).toBe("http://localhost:3000/auth/google/callback"); // trailing slash of APP_URL dropped
    expect(params.get("response_type")).toBe("code");
    expect(params.get("scope")).toBe("openid email profile");
    expect(params.get("code_challenge_method")).toBe("S256");
    expect((params.get("state") ?? "").length).toBeGreaterThanOrEqual(32);
    expect((params.get("nonce") ?? "").length).toBeGreaterThanOrEqual(32);
    expect((params.get("code_challenge") ?? "").length).toBeGreaterThanOrEqual(43);
    expect(url.toString()).not.toContain("test-client-secret"); // the secret never goes through the browser
    expect(url.toString()).not.toContain("code_verifier");
    // the state lives on the SERVER and in a short-lived cookie, and every start is a different one
    expect(await stateRows()).toBeGreaterThan(0);
    expect(jar.cookies.get("g_oauth")).toBe(params.get("state"));
    expect((await startLogin()).state).not.toBe(params.get("state"));
  });

  it("is not offered at all unless the client id, the secret AND APP_URL are set", async () => {
    for (const missing of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "APP_URL"]) {
      const saved = process.env[missing];
      delete process.env[missing];
      expect(env.googleEnabled, missing).toBe(false);
      expect(await outcome(() => googleLoginAction()), missing).toEqual({ kind: "redirect", to: "/login?google=off" });
      process.env[missing] = saved;
    }
    expect(env.googleEnabled).toBe(true);
    process.env.APP_URL = "not a url";
    expect(env.googleEnabled).toBe(false);
    // and the pages only show the button when it is enabled
    const login = (await import("node:fs")).readFileSync("app/login/page.tsx", "utf8") + (await import("node:fs")).readFileSync("app/register/page.tsx", "utf8");
    expect(login.match(/googleEnabled=\{env\.googleEnabled\}/g)?.length).toBe(2);
  });
});

// =====================================================================================================================
describe("logging in with Google", () => {
  it("signs in the account with that verified email, links the Google id the first time, and uses OUR session cookie", async () => {
    expect(await googleSubOf("alice@redteam.test")).toBeNull();
    const to = await loginWith({ sub: "g-alice", email: "alice@redteam.test" });
    expect(to).toBe("/dashboard");
    expect(await whoAmI()).toBe("alice@redteam.test");
    expect(jar.cookies.get("session")).toMatch(/^\d+\.\d+\.\d+\./); // our own signed cookie, not a Google token
    expect(await googleSubOf("alice@redteam.test")).toBe("g-alice");
    expect(jar.cookies.has("g_oauth")).toBe(false); // the short-lived state cookie is used up
    // next time the Google id finds the account
    jar.cookies.clear();
    expect(await loginWith({ sub: "g-alice", email: "alice@redteam.test" })).toBe("/dashboard");
    expect(await whoAmI()).toBe("alice@redteam.test");
  });

  it("an email in capitals still finds the account (Google's email is lower-cased)", async () => {
    expect(await loginWith({ sub: "g-alice", email: "Alice@RedTeam.test" })).toBe("/dashboard");
    expect(await whoAmI()).toBe("alice@redteam.test");
  });

  it("with no account for that email the person is sent to register (nothing is created)", async () => {
    const before = await userCount();
    expect(await loginWith({ sub: "g-stranger", email: "stranger@redteam.test" })).toBe("/register?google=noaccount");
    expect(await whoAmI()).toBeNull();
    expect(await userCount()).toBe(before);
  });

  it("an account already linked to a DIFFERENT Google account refuses (nobody takes over by having the same email)", async () => {
    await w.rows("UPDATE users SET google_sub = 'g-bob-real' WHERE id = $1", [w.bob]);
    expect(await loginWith({ sub: "g-impostor", email: "bob@redteam.test" })).toBe("/login?google=mismatch");
    expect(await whoAmI()).toBeNull();
    expect(await googleSubOf("bob@redteam.test")).toBe("g-bob-real");
  });

  it("Google can NEVER log anyone into the Main Admin account (even with the admin's verified email), and nothing is linked", async () => {
    const adminEmail = process.env.ADMIN_EMAIL as string;
    expect(await loginWith({ sub: "g-admin", email: adminEmail })).toBe("/login?google=admin");
    expect(await whoAmI()).toBeNull();
    expect(await googleSubOf(adminEmail)).toBeNull();
    // not even if the admin row somehow had a matching Google id
    await w.rows("UPDATE users SET google_sub = 'g-admin-2' WHERE email = $1", [adminEmail]);
    expect(await loginWith({ sub: "g-admin-2", email: "someone.else@example.com" })).toBe("/login?google=admin");
    expect(await whoAmI()).toBeNull();
    await w.rows("UPDATE users SET google_sub = NULL WHERE email = $1", [adminEmail]);
  });

  it("a teacher who is still waiting can sign in, and lands on 'Waiting for approval'", async () => {
    await w.rows("INSERT INTO users (email, name, password_hash, role, teacher_status) VALUES ('wait@redteam.test', 'Wait', 'x', 'teacher', 'pending')");
    expect(await loginWith({ sub: "g-wait", email: "wait@redteam.test" })).toBe("/waiting-approval");
  });
});

// =====================================================================================================================
describe("registering with Google", () => {
  it("a STUDENT: the class and the access code are checked first and kept on the server; the account is made after Google returns", async () => {
    const start = (await startRegister({ accountType: "student", classId: String(w.classA), code: CODE })) as Awaited<ReturnType<typeof startLogin>>;
    const saved = (await w.rows("SELECT mode, account_type, class_id FROM oauth_states WHERE state = $1", [start.state]))[0];
    expect(saved).toEqual({ mode: "register", account_type: "student", class_id: w.classA });
    // the browser only ever holds the random state, not the choices
    expect(JSON.stringify([...jar.cookies])).not.toContain(CODE);
    const to = await comeBack({ code: "auth-code", state: start.state }, { sub: "g-new-student", email: "newstudent@redteam.test", name: "Nina Newstudent" });
    expect(to).toBe("/dashboard");
    expect(await whoAmI()).toBe("newstudent@redteam.test");
    expect((await w.rows("SELECT name, role, class_id, teacher_status, password_hash, google_sub FROM users WHERE email = 'newstudent@redteam.test'"))[0]).toEqual({
      name: "Nina Newstudent", role: "student", class_id: w.classA, teacher_status: null, password_hash: null, google_sub: "g-new-student",
    });
  });

  it("a student WITHOUT the correct access code (or without a class) is stopped before Google is even contacted", async () => {
    const before = await stateRows();
    const wrongCode = (await startRegister({ accountType: "student", classId: String(w.classA), code: "wrong-code" })) as { kind: string; value: { error: string } };
    expect(wrongCode.kind).toBe("ok");
    expect(wrongCode.value.error).toMatch(/access code/);
    const noCode = (await startRegister({ accountType: "student", classId: String(w.classA) })) as { kind: string; value: { error: string } };
    expect(noCode.value.error).toMatch(/access code/);
    const noClass = (await startRegister({ accountType: "student", code: CODE })) as { kind: string; value: { error: string } };
    expect(noClass.value.error).toMatch(/class/i);
    const badClass = (await startRegister({ accountType: "student", classId: "999999", code: CODE })) as { kind: string; value: { error: string } };
    expect(badClass.value.error).toMatch(/class/i);
    // "accountType=admin" is just the student path (it needs the code too)
    const admin = (await startRegister({ accountType: "admin", classId: String(w.classA) })) as { kind: string; value: { error: string } };
    expect(admin.value.error).toMatch(/access code/);
    expect(await stateRows()).toBe(before); // nothing was stored, nothing sent to Google
    expect(tokenCalls).toHaveLength(0);
  });

  it("the callback alone cannot create a student: with a LOGIN state, or a made-up state, no account appears", async () => {
    const before = await userCount();
    const login = await startLogin(); // a login state carries no class and no code check
    expect(await comeBack({ code: "auth-code", state: login.state }, { sub: "g-sneaky", email: "sneaky@redteam.test" })).toBe("/register?google=noaccount");
    expect(await comeBack({ code: "auth-code", state: "made-up-state" })).toBe("/login?google=state");
    expect(await userCount()).toBe(before);
  });

  it("a TEACHER is created as pending (never approved), with the note, no class, and no access code", async () => {
    const start = (await startRegister({ accountType: "teacher", note: "Chemistry and Biology", role: "admin", teacher_status: "approved" })) as Awaited<ReturnType<typeof startLogin>>;
    const to = await comeBack({ code: "auth-code", state: start.state }, { sub: "g-new-teacher", email: "newteacher@redteam.test", name: "Tara Teacher" });
    expect(to).toBe("/waiting-approval");
    expect((await w.rows("SELECT role, teacher_status, class_id, teacher_note, password_hash, google_sub FROM users WHERE email = 'newteacher@redteam.test'"))[0]).toEqual({
      role: "teacher", teacher_status: "pending", class_id: null, teacher_note: "Chemistry and Biology", password_hash: null, google_sub: "g-new-teacher",
    });
  });

  it("registering with an email that already has an account is refused (it is never merged), including the Main Admin's", async () => {
    const start = (await startRegister({ accountType: "teacher" })) as Awaited<ReturnType<typeof startLogin>>;
    expect(await comeBack({ code: "auth-code", state: start.state }, { sub: "g-alice-2", email: "alice@redteam.test" })).toBe("/register?google=exists");
    expect(await whoAmI()).toBeNull();
    const adminEmail = process.env.ADMIN_EMAIL as string;
    const again = (await startRegister({ accountType: "teacher" })) as Awaited<ReturnType<typeof startLogin>>;
    expect(await comeBack({ code: "auth-code", state: again.state }, { sub: "g-admin-3", email: adminEmail })).toBe("/register?google=admin");
    expect((await w.rows("SELECT count(*)::int AS n FROM users WHERE role = 'admin'"))[0].n).toBe(1);
    expect(await googleSubOf(adminEmail)).toBeNull();
  });

  it("no Google flow can ever make an admin: there is still exactly one", async () => {
    expect((await w.rows("SELECT count(*)::int AS n FROM users WHERE role = 'admin'"))[0].n).toBe(1);
    expect((await w.rows("SELECT count(*)::int AS n FROM users WHERE role = 'teacher' AND teacher_status = 'approved' AND google_sub IS NOT NULL"))[0].n).toBe(0);
  });
});

// =====================================================================================================================
describe("a Google-only account (no password)", () => {
  it("cannot be logged into with a password, whatever is typed (and takes the same 'wrong email or password' answer)", async () => {
    const start = (await startRegister({ accountType: "teacher" })) as Awaited<ReturnType<typeof startLogin>>;
    await comeBack({ code: "auth-code", state: start.state }, { sub: "g-only", email: "googleonly@redteam.test", name: "Gail Googleonly" });
    jar.cookies.clear();
    for (const password of ["", "password", "Zebra-quartz-81", "not-a-real-hash", "null", "undefined", "x".repeat(300)]) {
      const r = await outcome(() => loginAction({}, form({ email: "googleonly@redteam.test", password })));
      expect(r.kind === "ok" && (r.value as { error?: string }).error, JSON.stringify(password.slice(0, 20))).toBe(password === "" ? "Please enter your email and password." : "Wrong email or password.");
    }
    expect(await whoAmI()).toBeNull();
    const unknown = await outcome(() => loginAction({}, form({ email: "nobody@redteam.test", password: "password" })));
    expect(unknown.kind === "ok" && (unknown.value as { error?: string }).error).toBe("Wrong email or password."); // does not reveal which accounts use Google
  });

  it("has no 'current password' to change (the change-password action refuses it like a wrong password)", async () => {
    const id = (await w.rows("SELECT id FROM users WHERE email = 'newstudent@redteam.test'"))[0].id as number;
    jar.cookies.clear();
    const { createSessionToken } = await import("@/lib/session-token");
    jar.cookies.set("session", createSessionToken(id, 0, process.env.SESSION_SECRET as string));
    const r = await outcome(() => changePasswordAction({}, form({ current: "anything-1", next: "Zebra-quartz-99", confirm: "Zebra-quartz-99" })));
    expect(r.kind === "ok" && (r.value as { error?: string }).error).toMatch(/current password is not correct/);
    expect((await w.rows("SELECT password_hash FROM users WHERE id = $1", [id]))[0].password_hash).toBeNull();
  });

  it("the database refuses an account with neither a password nor a Google id", async () => {
    const r = await w.rows("INSERT INTO users (email, name, password_hash, role, class_id) VALUES ('nothing@redteam.test', 'N', NULL, 'student', $1)", [w.classA]).then(() => "allowed", () => "refused");
    expect(r).toBe("refused");
  });
});

// =====================================================================================================================
describe("every way the sign-in can be attacked is rejected", () => {
  const alice = { sub: "g-alice", email: "alice@redteam.test" } as const;

  it("invalid state: missing, made-up, from another sign-in, without the cookie, replayed, or expired", async () => {
    const start = await startLogin();
    // made-up and missing
    expect(await comeBack({ code: "c", state: "made-up" }, alice)).toBe("/login?google=state");
    expect(await comeBack({ code: "c" }, alice)).toBe("/login?google=state");
    expect(await whoAmI()).toBeNull();
    // the cookie of ANOTHER sign-in (someone pushes their own link into this browser)
    const other = await startLogin();
    jar.cookies.set("g_oauth", start.state); // this browser holds the first state ...
    expect(await comeBack({ code: "c", state: other.state }, alice)).toBe("/login?google=state"); // ... but arrives with the second
    // no cookie at all
    const third = await startLogin();
    jar.cookies.delete("g_oauth");
    expect(await comeBack({ code: "c", state: third.state }, alice)).toBe("/login?google=state");
    expect(tokenCalls).toHaveLength(0); // never even asked Google for a token
    // replay: the very same, valid callback works ONCE
    const fourth = await startLogin();
    expect(await comeBack({ code: "c", state: fourth.state }, alice)).toBe("/dashboard");
    jar.cookies.set("g_oauth", fourth.state);
    expect(await comeBack({ code: "c", state: fourth.state }, alice)).toBe("/login?google=state");
    // expired (10 minutes)
    const fifth = await startLogin();
    await w.rows("UPDATE oauth_states SET expires_at = now() - interval '1 minute' WHERE state = $1", [fifth.state]);
    jar.cookies.clear();
    jar.cookies.set("g_oauth", fifth.state);
    expect(await comeBack({ code: "c", state: fifth.state }, alice)).toBe("/login?google=state");
    expect(await whoAmI()).toBeNull();
  });

  it("a wrong audience (a token made for ANOTHER app) is rejected", async () => {
    expect(await loginWith({ ...alice, aud: "someone-elses-client.apps.googleusercontent.com" })).toBe("/login?google=invalid");
    expect(await whoAmI()).toBeNull();
  });

  it("an expired token is rejected", async () => {
    expect(await loginWith({ ...alice, exp: Math.floor(Date.now() / 1000) - 3600 })).toBe("/login?google=invalid");
    expect(await loginWith({ ...alice, omit: ["exp"] })).toBe("/login?google=invalid"); // no expiry at all
    expect(await whoAmI()).toBeNull();
  });

  it("a token signed by somebody else (a forgery) is rejected, and so is a wrong issuer", async () => {
    expect(await loginWith({ ...alice, signedBy: "forger" })).toBe("/login?google=invalid");
    expect(await loginWith({ ...alice, iss: "https://accounts.evil.example" })).toBe("/login?google=invalid");
    expect(await whoAmI()).toBeNull();
  });

  it("a token for a different sign-in (wrong or missing nonce) is rejected", async () => {
    const start = await startLogin();
    nextIdToken = (nonce) => signIdToken({ ...alice, nonce: `${nonce}-tampered` });
    expect(await comeBack({ code: "c", state: start.state })).toBe("/login?google=invalid");
    const again = await startLogin();
    nextIdToken = (nonce) => signIdToken({ ...alice, nonce, omit: ["nonce"] });
    expect(await comeBack({ code: "c", state: again.state })).toBe("/login?google=invalid");
    expect(await whoAmI()).toBeNull();
  });

  it("email_verified = false (or missing, or the wrong type) is rejected", async () => {
    await w.rows("UPDATE users SET google_sub = NULL, password_hash = 'not-a-real-hash' WHERE id = $1", [w.alice]); // earlier tests linked her; start unlinked
    expect(await loginWith({ ...alice, email_verified: false })).toBe("/login?google=unverified");
    expect(await loginWith({ ...alice, email_verified: "false" })).toBe("/login?google=unverified");
    expect(await loginWith({ ...alice, email_verified: 1 })).toBe("/login?google=unverified");
    expect(await loginWith({ ...alice, omit: ["email_verified"] })).toBe("/login?google=unverified");
    expect(await loginWith({ ...alice, omit: ["email"] })).toBe("/login?google=invalid");
    expect(await whoAmI()).toBeNull();
    expect(await googleSubOf("alice@redteam.test")).toBeNull();
  });

  it("the wrong email domain is rejected when GOOGLE_ALLOWED_DOMAINS is set (and any domain works when it is empty)", async () => {
    process.env.GOOGLE_ALLOWED_DOMAINS = "School.org, @students.school.org";
    expect(env.googleAllowedDomains).toEqual(["school.org", "students.school.org"]);
    expect(await loginWith({ ...alice })).toBe("/login?google=domain"); // alice@redteam.test is not on the list
    expect(await loginWith({ sub: "g-x", email: "alice@redteam.test.evil.com" })).toBe("/login?google=domain");
    expect(await loginWith({ sub: "g-x", email: "alice@evilschool.org" })).toBe("/login?google=domain");
    expect(await whoAmI()).toBeNull();
    await w.rows("UPDATE users SET email = 'alice@school.org' WHERE id = $1", [w.alice]);
    expect(await loginWith({ sub: "g-alice", email: "alice@school.org" })).toBe("/dashboard");
    await w.rows("UPDATE users SET email = 'alice@redteam.test', google_sub = NULL, password_hash = 'not-a-real-hash' WHERE id = $1", [w.alice]);
    delete process.env.GOOGLE_ALLOWED_DOMAINS;
    jar.cookies.clear();
    expect(await loginWith({ ...alice })).toBe("/dashboard");
    // the pure rule
    expect(domainAllowed("a@x.org", [])).toBe(true);
    expect(domainAllowed("a@X.ORG", ["x.org"])).toBe(true);
    expect(domainAllowed("a@y.org", ["x.org"])).toBe(false);
  });

  it("the person pressing Cancel at Google, or Google reporting an error, ends in a friendly message and no session", async () => {
    const start = await startLogin();
    expect(await comeBack({ error: "access_denied", state: start.state })).toBe("/login?google=cancelled");
    const again = await startLogin();
    expect(await comeBack({ error: "server_error", state: again.state })).toBe("/login?google=failed");
    expect(tokenCalls).toHaveLength(0);
    expect(await whoAmI()).toBeNull();
    // an error during REGISTER goes back to the register page
    const reg = (await startRegister({ accountType: "teacher" })) as Awaited<ReturnType<typeof startLogin>>;
    expect(await comeBack({ error: "access_denied", state: reg.state })).toBe("/register?google=cancelled");
  });

  it("when Google's token endpoint refuses the code (wrong PKCE verifier, used code) the sign-in fails safely", async () => {
    const start = await startLogin();
    lastChallenge = "a-different-challenge"; // Google would see a verifier that does not match
    nextIdToken = (nonce) => signIdToken({ ...alice, nonce });
    expect(await comeBack({ code: "c", state: start.state })).toBe("/login?google=failed");
    expect(await whoAmI()).toBeNull();
  });

  it("only OUR short codes ever reach the page as text: a made-up ?google= value shows nothing", async () => {
    const { googleMessageFor, GOOGLE_MESSAGES } = await import("@/lib/google/oauth");
    expect(googleMessageFor("<script>alert(1)</script>")).toBeNull();
    expect(googleMessageFor("__proto__")).toBeNull();
    expect(googleMessageFor("toString")).toBeNull();
    expect(googleMessageFor(undefined)).toBeNull();
    for (const code of Object.keys(GOOGLE_MESSAGES)) expect(googleMessageFor(code)).toBe(GOOGLE_MESSAGES[code as keyof typeof GOOGLE_MESSAGES]);
  });

  it("the Google start is rate limited per IP", async () => {
    jar.headers = { "x-forwarded-for": "198.51.100.250" };
    const results: string[] = [];
    for (let i = 0; i < 33; i++) {
      const r = await outcome(() => googleLoginAction());
      results.push(r.kind === "redirect" ? (r.to.startsWith("https://accounts.google.com") ? "started" : r.to) : r.kind);
    }
    expect(results.filter((r) => r === "started")).toHaveLength(30);
    expect(results.slice(30)).toEqual(["/login?google=busy", "/login?google=busy", "/login?google=busy"]);
  });
});
