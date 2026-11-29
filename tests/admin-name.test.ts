// ADMIN_NAME: the optional display name of the admin account (read by lib/env.ts, applied by lib/startup.ts).
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { env } from "@/lib/env";

const original = process.env.ADMIN_NAME;
afterEach(() => {
  if (original === undefined) delete process.env.ADMIN_NAME;
  else process.env.ADMIN_NAME = original;
});

describe("ADMIN_NAME", () => {
  it("defaults to Teacher when unset or blank", () => {
    delete process.env.ADMIN_NAME;
    expect(env.adminName).toBe("Teacher");
    expect(env.adminNameIsSet).toBe(false);
    process.env.ADMIN_NAME = "   ";
    expect(env.adminName).toBe("Teacher");
    expect(env.adminNameIsSet).toBe(false);
  });

  it("uses the trimmed, single-spaced name and caps it at 60 characters", () => {
    process.env.ADMIN_NAME = "  Hakimov  ";
    expect(env.adminName).toBe("Hakimov");
    expect(env.adminNameIsSet).toBe(true);
    process.env.ADMIN_NAME = "A   B";
    expect(env.adminName).toBe("A B");
    process.env.ADMIN_NAME = "x".repeat(100);
    expect(env.adminName).toHaveLength(60);
  });

  it("start-up only ever renames the admin's NAME (never password or email), and only when ADMIN_NAME is set", () => {
    const src = readFileSync("lib/startup.ts", "utf8");
    expect(src).toMatch(/if \(env\.adminNameIsSet\)/);
    expect(src).toMatch(/UPDATE users SET name = \$1 WHERE email = \$2 AND role = 'admin'/);
    expect(src).not.toMatch(/UPDATE users SET[^`"]*password_hash/);
  });
});
