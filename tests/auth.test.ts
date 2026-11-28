import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "@/lib/password";
import { createSessionToken, verifySessionToken } from "@/lib/session-token";

const SECRET = "x".repeat(40);

describe("password hashing", () => {
  it("accepts the right password and rejects a wrong one", async () => {
    const hash = await hashPassword("correct horse");
    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("correct horse", hash)).toBe(true);
    expect(await verifyPassword("wrong horse", hash)).toBe(false);
  });

  it("uses a different salt every time", async () => {
    expect(await hashPassword("same")).not.toBe(await hashPassword("same"));
  });

  it("never matches when there is no stored hash (unknown email)", async () => {
    expect(await verifyPassword("anything", null)).toBe(false);
  });
});

describe("session tokens", () => {
  it("round-trips a user id and the session version", () => {
    expect(verifySessionToken(createSessionToken(42, 3, SECRET), SECRET)).toEqual({ userId: 42, version: 3 });
  });

  it("rejects a token signed with another secret", () => {
    const token = createSessionToken(42, 0, "y".repeat(40));
    expect(verifySessionToken(token, SECRET)).toBeNull();
  });

  it("rejects a token whose user id was changed", () => {
    const [, version, exp, sig] = createSessionToken(42, 0, SECRET).split(".");
    expect(verifySessionToken(`1.${version}.${exp}.${sig}`, SECRET)).toBeNull();
  });

  it("rejects a token whose session version was changed (it is part of the signature)", () => {
    const [id, , exp, sig] = createSessionToken(42, 0, SECRET).split(".");
    expect(verifySessionToken(`${id}.9.${exp}.${sig}`, SECRET)).toBeNull();
  });

  it("rejects an expired token", () => {
    const longAgo = Math.floor(Date.now() / 1000) - 30 * 24 * 60 * 60;
    expect(verifySessionToken(createSessionToken(42, 0, SECRET, longAgo), SECRET)).toBeNull();
  });

  it("rejects garbage and the old three-part token format", () => {
    expect(verifySessionToken(undefined, SECRET)).toBeNull();
    expect(verifySessionToken("nonsense", SECRET)).toBeNull();
    expect(verifySessionToken("42.1999999999.abcdef", SECRET)).toBeNull(); // old format: everyone logs in once more
  });
});
