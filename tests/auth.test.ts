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
  it("round-trips a user id", () => {
    expect(verifySessionToken(createSessionToken(42, SECRET), SECRET)).toBe(42);
  });

  it("rejects a token signed with another secret", () => {
    const token = createSessionToken(42, "y".repeat(40));
    expect(verifySessionToken(token, SECRET)).toBeNull();
  });

  it("rejects a token whose user id was changed", () => {
    const [, exp, sig] = createSessionToken(42, SECRET).split(".");
    expect(verifySessionToken(`1.${exp}.${sig}`, SECRET)).toBeNull();
  });

  it("rejects an expired token", () => {
    const longAgo = Math.floor(Date.now() / 1000) - 30 * 24 * 60 * 60;
    expect(verifySessionToken(createSessionToken(42, SECRET, longAgo), SECRET)).toBeNull();
  });

  it("rejects garbage", () => {
    expect(verifySessionToken(undefined, SECRET)).toBeNull();
    expect(verifySessionToken("nonsense", SECRET)).toBeNull();
  });
});
