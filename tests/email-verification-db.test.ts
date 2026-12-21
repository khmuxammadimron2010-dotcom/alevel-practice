// Teacher email verification on the in-memory database. The mail service is faked: no real email is ever sent.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());

import { query } from "@/lib/db";
import { __setMailFetchForTests } from "@/lib/mail";
import { createVerificationToken, resendVerificationEmail, sendVerificationEmail, verifyToken } from "@/lib/email-verification";
import { createAccount } from "@/lib/registration";
import { listTeachers, setTeacherStatus } from "@/lib/admin/teachers";

const sent: { to: string[]; text: string }[] = [];
let teacher = 0;
let adminId = 0;

beforeAll(async () => {
  adminId = (await query<{ id: number }>("INSERT INTO users (email, name, password_hash, role) VALUES ('a@x.test','Admin','x','admin') RETURNING id"))[0].id;
});
beforeEach(async () => {
  sent.length = 0;
  process.env.RESEND_API_KEY = "test-key";
  process.env.MAIL_FROM = "Test <noreply@example.test>";
  process.env.APP_URL = "https://site.example.test";
  __setMailFetchForTests((async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch);
  await query("DELETE FROM users WHERE email LIKE 't%@x.test'");
  teacher = (await createAccount({ type: "teacher", name: "T", email: `t${Date.now()}@x.test`, passwordHash: "h", googleSub: null, classId: null, teacherNote: null }))!.id;
});

describe("teacher email verification", () => {
  it("a new password teacher is NOT verified; a Google teacher is", async () => {
    expect((await listTeachers()).find((t) => t.id === teacher)?.emailVerified).toBe(false);
    const g = (await createAccount({ type: "teacher", name: "G", email: "tg@x.test", passwordHash: null, googleSub: "sub-1", classId: null, teacherNote: null }))!.id;
    expect((await listTeachers()).find((t) => t.id === g)?.emailVerified).toBe(true);
  });

  it("sends one email with a link, stores only the hash, and the link works once", async () => {
    expect(await sendVerificationEmail(teacher)).toBe(true);
    expect(sent).toHaveLength(1);
    const token = /token=([A-Za-z0-9_-]+)/.exec(sent[0].text)![1];
    expect(sent[0].text).toContain("https://site.example.test/verify-email?token=");
    const rows = await query<{ token_hash: string }>("SELECT token_hash FROM email_verifications WHERE user_id = $1", [teacher]);
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).not.toContain(token);
    expect(await verifyToken(token)).toBe(true);
    expect(await verifyToken(token)).toBe(false); // single use
    expect((await listTeachers()).find((t) => t.id === teacher)?.emailVerified).toBe(true);
  });

  it("wrong, malformed and expired tokens do nothing", async () => {
    expect(await verifyToken("nope")).toBe(false);
    expect(await verifyToken("A".repeat(43))).toBe(false);
    const token = await createVerificationToken(teacher);
    await query("UPDATE email_verifications SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [teacher]);
    expect(await verifyToken(token)).toBe(false);
    expect((await listTeachers()).find((t) => t.id === teacher)?.emailVerified).toBe(false);
  });

  it("a new token replaces the old one", async () => {
    const a = await createVerificationToken(teacher);
    const b = await createVerificationToken(teacher);
    expect(await verifyToken(a)).toBe(false);
    expect(await verifyToken(b)).toBe(true);
  });

  it("with email on, an unverified teacher cannot be approved; after verifying, they can", async () => {
    expect(await setTeacherStatus(teacher, "approved", adminId)).toBe(false);
    await verifyToken(await createVerificationToken(teacher));
    expect(await setTeacherStatus(teacher, "approved", adminId)).toBe(true);
  });

  it("with email OFF nothing changes: approval works and nothing is sent", async () => {
    delete process.env.RESEND_API_KEY;
    expect(await sendVerificationEmail(teacher)).toBe(false);
    expect(sent).toHaveLength(0);
    expect(await setTeacherStatus(teacher, "approved", adminId)).toBe(true);
  });

  it("asking again is limited to 3 per hour and a failing mail service reports failure", async () => {
    for (let i = 0; i < 3; i++) expect(await resendVerificationEmail(teacher)).toMatch(/We sent/);
    expect(await resendVerificationEmail(teacher)).toMatch(/Too many/);
    __setMailFetchForTests((async () => new Response("no", { status: 500 })) as unknown as typeof fetch);
    expect(await sendVerificationEmail(teacher)).toBe(false);
  });
});
