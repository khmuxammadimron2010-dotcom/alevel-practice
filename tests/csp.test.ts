// The Content-Security-Policy: strict in production (no eval), and development gets only what React's development tools need.
import { afterEach, describe, expect, it, vi } from "vitest";
import { contentSecurityPolicy } from "../lib/csp";
import nextConfig from "../next.config";

const directive = (policy: string, name: string) => policy.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? "";

afterEach(() => vi.unstubAllEnvs());

describe("Content-Security-Policy", () => {
  it("the PRODUCTION policy does NOT allow eval anywhere, and has no websocket or wildcard sources", () => {
    const production = contentSecurityPolicy(true);
    expect(production).not.toContain("unsafe-eval");
    expect(production).not.toMatch(/wasm-unsafe-eval|\bws:|\bwss:|\*/);
    expect(directive(production, "script-src")).toBe("script-src 'self' 'unsafe-inline'");
    expect(directive(production, "connect-src")).toBe("connect-src 'self'");
  });

  it("the DEVELOPMENT policy allows eval (React development needs it) and the hot-reload websocket", () => {
    const development = contentSecurityPolicy(false);
    expect(directive(development, "script-src")).toContain("'unsafe-eval'");
    expect(directive(development, "connect-src")).toMatch(/ws:/);
  });

  it("both keep the protections that do not depend on the environment", () => {
    for (const policy of [contentSecurityPolicy(true), contentSecurityPolicy(false)]) {
      expect(policy).toContain("default-src 'self'");
      expect(policy).toContain("object-src 'none'");
      expect(policy).toContain("base-uri 'self'");
      expect(policy).toContain("form-action 'self'");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(directive(policy, "script-src")).not.toMatch(/https?:|\*/); // never a script from another site
    }
  });

  it("next.config.ts really sends the production policy in production and the development one otherwise", async () => {
    const sent = async () => {
      const groups = await (nextConfig.headers as () => Promise<{ headers: { key: string; value: string }[] }[]>)();
      return groups[0].headers.find((h) => h.key === "Content-Security-Policy")?.value ?? "";
    };
    vi.stubEnv("NODE_ENV", "production");
    expect(await sent()).toBe(contentSecurityPolicy(true));
    expect(await sent()).not.toContain("unsafe-eval");
    vi.stubEnv("NODE_ENV", "development");
    expect(await sent()).toBe(contentSecurityPolicy(false));
    expect(await sent()).toContain("'unsafe-eval'");
  });
});

describe("static asset caching", () => {
  it("the logo is cached for a week, and the security headers still apply to every route", async () => {
    const rules = await nextConfig.headers!();
    const logo = rules.find((r) => r.source === "/dis-logo.png");
    expect(logo?.headers).toContainEqual({ key: "Cache-Control", value: expect.stringContaining("max-age=604800") });
    expect(rules.some((r) => r.source === "/(.*)" && r.headers.some((h) => h.key === "Content-Security-Policy"))).toBe(true);
    expect(nextConfig.poweredByHeader).toBe(false);
    expect(nextConfig.compress).not.toBe(false);
  });
});
