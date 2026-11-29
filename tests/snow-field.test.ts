// Source scan of the wind-reactive snow canvas (components/SnowField.tsx), like the other file-reading tests.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
// Comments may mention forbidden words; check code only.
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const field = read("components/SnowField.tsx");
const code = strip(field);
const css = read("app/globals.css");

describe("SnowField.tsx", () => {
  it("is a client component with one hidden canvas", () => {
    expect(field).toMatch(/^\s*(\/\/.*\n|\/\*[\s\S]*?\*\/\s*)*["']use client["']/);
    expect(code).toMatch(/<canvas[^>]*aria-hidden=["{]*(true|"true")["}]*/);
    expect(code).toMatch(/className=["']snow-canvas["']/);
    expect((code.match(/<canvas/g) ?? []).length).toBe(1);
  });
  it("the CSS class never takes pointer events and is hidden in print", () => {
    const rule = /\.snow-canvas\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/pointer-events:\s*none/);
    expect(rule).toMatch(/position:\s*fixed/);
    expect(rule).toMatch(/z-index:\s*-1/);
    expect(css).toMatch(/@media\s+print[\s\S]*\.snow-canvas/);
  });
  it("respects reduced motion, hidden tabs and touch devices", () => {
    expect(code).toContain("prefers-reduced-motion");
    expect(code).toContain("document.hidden");
    expect(code).toContain("visibilitychange");
    expect(code).toContain("(hover: none)");
  });
  it("cleans up after itself", () => {
    expect(code).toContain("removeEventListener");
    expect(code).toContain("cancelAnimationFrame");
    expect(code).toContain("requestAnimationFrame");
    expect(code).toContain("pointermove");
    expect(code).toMatch(/passive:\s*true/);
    expect(code).toContain('dataset.snow = "canvas"');
  });
  it("reads its colour from --flake and has no colour literal", () => {
    expect(code).toContain("--flake");
    expect(code).toContain("getComputedStyle");
    expect(code).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(code).not.toMatch(/\brgba?\(|\bhsla?\(/);
  });
  it("builds a snow pile from the pure pile functions, in the footer's place", () => {
    for (const fn of ["createPile", "resizePile", "pileHeightAt", "shouldLand", "landOnPile", "settlePile"]) {
      expect(code).toMatch(new RegExp(`import\\s*\\{[^}]*\\b${fn}\\b[^}]*\\}\\s*from\\s*["']@/lib/snow-physics["']`));
    }
    expect(code).toContain("querySelector(\"footer\")");
    expect(code).toMatch(/shouldLand\(/);
    expect(code).toMatch(/landOnPile\(/);
    expect(code).toMatch(/settlePile\(/);
    expect(code).toContain("--snow-soft");
    expect(code).toContain('getPropertyValue("--snow")');
  });
  it("listens to scroll passively and removes it again; reduced motion has no pile loop", () => {
    expect(code).toMatch(/addEventListener\("scroll",[^)]*passive:\s*true/);
    expect(code).toContain('removeEventListener("scroll"');
    expect(code).toMatch(/if \(running\) drawPile\(\)/);
  });
  it("has no network, storage, eval or raw HTML", () => {
    expect(code).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|localStorage|sessionStorage|\beval\s*\(|new Function|innerHTML|dangerouslySetInnerHTML/);
  });
  it("does not import admin or marking code", () => {
    const imports = code.match(/from\s+["'][^"']+["']/g) ?? [];
    for (const i of imports) expect(i).not.toMatch(/lib\/admin|lib\/marking|\/db["']|mark_schemes/);
  });
});

describe("lib/snow-physics.ts", () => {
  it("is pure: no DOM, no imports of server code", () => {
    const p = strip(read("lib/snow-physics.ts"));
    expect(p).not.toMatch(/\bdocument\.|\bwindow\.|requestAnimationFrame|Math\.random\s*\(/);
    expect(p).not.toMatch(/from\s+["'][^"']*(lib\/admin|lib\/marking|db)["']/);
  });
});

describe("app/layout.tsx", () => {
  const layout = strip(read("app/layout.tsx"));
  it("mounts SnowField only when SEASON is set", () => {
    expect(layout).toMatch(/import\s+\{?\s*SnowField\s*\}?\s+from/);
    const uses = layout.match(/<SnowField\b/g) ?? [];
    expect(uses).toHaveLength(1);
    expect(layout).toMatch(/SEASON\s*(&&|\?)[^\n]*<SnowField|\{\s*SEASON\s*(&&|\?)\s*\(?\s*<SnowField/);
  });
});
