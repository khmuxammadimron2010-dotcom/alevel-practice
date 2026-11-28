// RED TEAM, item 15: npm audit and dependency supply-chain / known-vulnerability checks.
// Reads package.json + package-lock.json and runs `npm audit --json` when npm registry is reachable.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

describe("15. dependencies and npm audit", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8")) as {
    lockfileVersion: number;
    packages: Record<string, { version?: string; resolved?: string; integrity?: string; link?: boolean }>;
  };

  it("uses lockfile v3 with integrity hashes and registry HTTPS URLs only (no git, http, or file dependencies)", () => {
    expect(lock.lockfileVersion).toBeGreaterThanOrEqual(3);
    const badSources: string[] = [];
    const missingIntegrity: string[] = [];
    for (const [pkgPath, meta] of Object.entries(lock.packages)) {
      if (pkgPath === "" || meta.link) continue;
      if (meta.resolved && !meta.resolved.startsWith("https://registry.npmjs.org/")) {
        badSources.push(`${pkgPath}: ${meta.resolved}`);
      }
      if (meta.resolved && !meta.integrity?.startsWith("sha512-")) {
        missingIntegrity.push(pkgPath);
      }
    }
    expect(badSources).toEqual([]);
    expect(missingIntegrity).toEqual([]);
  });

  it("has no unpinned wildcards or URL specifiers in package.json", () => {
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const [name, range] of Object.entries(allDeps)) {
      expect(range, name).not.toMatch(/\*|latest|git|http:|https:|file:/i);
    }
  });

  it("npm audit reports 0 known vulnerabilities (critical, high, moderate, low)", () => {
    let raw = "";
    try {
      raw = execFileSync("npm", ["audit", "--json"], { cwd: ROOT, encoding: "utf8", timeout: 20_000 });
    } catch (err) {
      // npm audit exits non-zero when vulnerabilities exist (stdout still has JSON) OR when offline.
      const out = (err as { stdout?: string; stderr?: string }).stdout ?? "";
      if (!out.trim().startsWith("{")) {
        throw new Error(`npm audit could not run: ${(err as Error).message}`);
      }
      raw = out;
    }
    const report = JSON.parse(raw) as {
      error?: { code?: string; summary?: string };
      metadata?: { vulnerabilities?: Record<string, number> };
    };
    // Skip gracefully only if offline / DNS unreachable; otherwise enforce 0 vulnerabilities.
    if (report.error && /ENOTFOUND|EAI_AGAIN|ENETUNREACH|ETIMEDOUT/.test(String(report.error.code ?? report.error.summary))) {
      return;
    }
    expect(report.error).toBeUndefined();
    expect(report.metadata?.vulnerabilities).toMatchObject({
      critical: 0,
      high: 0,
      moderate: 0,
      low: 0,
      total: 0,
    });
  }, 30_000);
});
