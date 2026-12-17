// The design rules (Dombit International School: white + violet, with an optional dark version), kept honest by tests.
// No browser needed.
//  - every colour is a variable defined in ONE of two blocks (light = :root, dark = :root[data-theme="dark"]) and
//    used only through var(--role), SVG charts included; both themes define every role
//  - text contrast meets WCAG AA in BOTH themes; red and green are only for errors / correct answers
//  - the switch: a tiny script in <head> (no flash), a real accessible <button>, choice remembered safely
//  - the logo file is used exactly as it is; in dark mode it sits on a pale badge; past-paper pictures keep a white frame
//  - animations are CSS only, cheap, work in both themes and are switched off for prefers-reduced-motion
//  - every CSS class the pages use has a style
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { farthestCornerRadius } from "../lib/theme-wave";
import { DARK_LOGO_URL, ORIGINAL_LOGO_URL } from "../lib/site-settings";
import { SchoolMark } from "../components/SchoolMark";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const css = read("app/globals.css");

function filesUnder(dir: string, pattern: RegExp): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...filesUnder(rel, pattern));
    else if (pattern.test(entry.name)) out.push(rel);
  }
  return out;
}

// --- reading the stylesheet: the light block, the dark block, and everything else --------------------------------------
const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
const DARK_BLOCK = /:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/;
const LIGHT_BLOCK = /:root\s*\{([\s\S]*?)\n\}/;
const lightBlock = LIGHT_BLOCK.exec(withoutComments)?.[1] ?? "";
const darkBlock = DARK_BLOCK.exec(withoutComments)?.[1] ?? "";
const outsideRoot = withoutComments.replace(DARK_BLOCK, "").replace(LIGHT_BLOCK, "");

const parseVariables = (block: string) => new Map([...block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()] as const));
const light = parseVariables(lightBlock);
const dark = parseVariables(darkBlock);
type Theme = "light" | "dark";
const themes: Theme[] = ["light", "dark"];

/** A role's final colour in a theme, following var(--other) references (dark falls back to the light block for shared names). */
function colour(name: string, theme: Theme = "light"): string {
  let value = (theme === "dark" ? dark.get(name) ?? light.get(name) : light.get(name)) ?? "";
  for (let i = 0; i < 5; i++) {
    const ref = /^var\((--[a-z0-9-]+)\)$/.exec(value);
    if (!ref) break;
    value = (theme === "dark" ? dark.get(ref[1]) ?? light.get(ref[1]) : light.get(ref[1])) ?? "";
  }
  return value.toLowerCase();
}

// Names that are not colours / roles that must exist in both themes.
// (--veil, --bg-blur and --site-bg-image* are the /admin/personalize settings: the same in both themes, set by the layout's <style>)
const SHARED_ONLY_IN_LIGHT = /^--(violet-|white$|radius|ease$|veil$|bg-blur$|site-bg-image)/;
const roleNames = [...light.keys()].filter((n) => !SHARED_ONLY_IN_LIGHT.test(n));

// --- WCAG contrast ------------------------------------------------------------------------------------------------------
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("two palettes: every colour is a variable, defined in the light or the dark block only", () => {
  it("finds both palettes (guards against reading nothing)", () => {
    expect(lightBlock.length).toBeGreaterThan(500);
    expect(darkBlock.length).toBeGreaterThan(300);
    expect(light.size).toBeGreaterThan(35);
    expect(dark.size).toBeGreaterThan(25);
    for (const name of ["--violet-600", "--violet-950", "--violet-50", "--bg", "--surface", "--text", "--brand", "--link", "--chart", "--danger", "--success", "--focus-ring", "--picture-frame", "--tile-bg"]) {
      expect(light.has(name), `light ${name}`).toBe(true);
    }
  });

  it("the DARK theme defines every role the light theme defines (so switching can never leave a colour behind)", () => {
    expect(roleNames.length).toBeGreaterThan(25);
    expect(roleNames.filter((n) => !dark.has(n))).toEqual([]);
    expect([...dark.keys()].filter((n) => !light.has(n) && n !== "color-scheme")).toEqual([]); // and nothing dark-only
  });

  it("each block defines a variable only once, and every colour role is a real colour in both themes", () => {
    for (const block of [lightBlock, darkBlock]) {
      const names = [...block.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]);
      expect(names.length).toBe(new Set(names).size);
    }
    const colourRoles = ["--bg", "--surface", "--surface-soft", "--surface-tint", "--surface-strong", "--text", "--heading", "--muted", "--border", "--border-strong", "--brand", "--primary", "--primary-hover", "--on-primary", "--link", "--accent", "--ink", "--ink-soft", "--chart", "--focus-outline", "--danger", "--danger-bg", "--danger-border", "--success", "--picture-frame"];
    for (const theme of themes) for (const name of colourRoles) expect(colour(name, theme), `${theme} ${name}`).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("the stylesheet uses no literal colour outside the two palette blocks (hex, rgb(), hsl(), or colour names)", () => {
    const stripped = outsideRoot.replace(/var\(--[a-z0-9-]+\)/g, "");
    expect(stripped).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(stripped).not.toMatch(/\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\s*\(/i);
    expect(stripped).not.toMatch(/(?:color|background|border|fill|stroke|outline|shadow)[a-z-]*\s*:[^;{}]*\b(?:white|black|red|green|blue|gray|grey|purple|violet|orange|yellow|pink|brown|navy)\b/i);
  });

  it("every var(--name) the stylesheet uses is defined", () => {
    const used = new Set([...withoutComments.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]));
    expect(used.size).toBeGreaterThan(30);
    // --wave-x / --wave-y / --wave-r are set by components/ThemeToggle.tsx at the moment of the theme change (the CSS has
    // fallbacks), so they are the only variables that are not defined in the stylesheet itself
    const setByTheJavaScript = new Set(["--wave-x", "--wave-y", "--wave-r"]);
    expect([...used].filter((name) => !light.has(name) && !setByTheJavaScript.has(name))).toEqual([]);
  });

  it("the markup has no inline styles and no colours of its own (the SVG charts and icons use CSS classes / currentColor)", () => {
    const files = [...filesUnder("app", /\.tsx$/), ...filesUnder("components", /\.tsx$/)];
    expect(files.length).toBeGreaterThan(20);
    const offenders: string[] = [];
    for (const f of files) {
      const text = read(f);
      if (/\bstyle=\{/.test(text)) offenders.push(`${f}: inline style`);
      for (const m of text.matchAll(/#[0-9a-fA-F]{6}\b|\brgba?\(|\bhsla?\(/g)) {
        // the one allowed exception: the phone browser-bar colour in the layout (checked against the CSS below)
        if (!(f === "app/layout.tsx" && /themeColor/.test(text))) offenders.push(`${f}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the phone browser-bar colour is the logo's violet from the stylesheet", () => {
    const themeColor = /themeColor:\s*"(#[0-9a-fA-F]{6})"/.exec(read("app/layout.tsx"))?.[1].toLowerCase();
    expect(themeColor).toBe(colour("--violet-600"));
    expect(colour("--brand")).toBe(colour("--violet-600"));
  });
});

describe("light is the default; dark keeps the violet identity", () => {
  it("scrollbars and form controls match the theme (color-scheme)", () => {
    expect(lightBlock).toMatch(/color-scheme:\s*light/);
    expect(darkBlock).toMatch(/color-scheme:\s*dark/);
    expect(withoutComments).not.toMatch(/prefers-color-scheme/); // the choice is the visitor's button, not the computer's setting
  });

  it("light: the page is white or very pale violet, cards are white, and every scale colour is a violet", () => {
    expect(colour("--bg")).toBe(colour("--violet-50"));
    expect(colour("--surface")).toBe("#ffffff");
    expect(luminance(colour("--bg"))).toBeGreaterThan(0.9);
    for (const [name] of light) {
      if (!/^--violet-/.test(name)) continue;
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(colour(name).slice(i, i + 2), 16));
      expect(b, `${name} blue`).toBeGreaterThan(g);
      expect(r, `${name} red`).toBeGreaterThan(g);
    }
  });

  it("dark: very dark violet backgrounds (not pure black), slightly lighter violet cards, light text, bright violet accents", () => {
    for (const name of ["--bg", "--surface", "--surface-soft", "--surface-tint", "--surface-strong", "--border", "--border-strong"]) {
      const hex = colour(name, "dark");
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      expect(hex, name).not.toBe("#000000");
      expect(b, `${name} blue`).toBeGreaterThan(g); // violet-tinted, never grey or black
      expect(r, `${name} red`).toBeGreaterThan(g);
    }
    expect(luminance(colour("--bg", "dark"))).toBeLessThan(0.02);
    expect(luminance(colour("--surface", "dark"))).toBeGreaterThan(luminance(colour("--bg", "dark"))); // cards are lighter than the page
    expect(luminance(colour("--text", "dark"))).toBeGreaterThan(0.7);
    for (const name of ["--link", "--chart", "--accent", "--primary"]) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(colour(name, "dark").slice(i, i + 2), 16));
      expect(b, `${name} blue`).toBeGreaterThan(g);
      expect(r, `${name} red`).toBeGreaterThan(g);
    }
  });

  it("red is only used for errors and wrong answers, green only for correct answers (in both themes: same rules, different values)", () => {
    const uses = (name: string) => outsideRoot.split("}").filter((rule) => rule.includes(`var(${name})`)).map((rule) => rule.split("{")[0].trim());
    const red = [...uses("--danger"), ...uses("--danger-bg"), ...uses("--danger-border")].join(" ");
    const green = uses("--success").join(" ");
    expect(green).toMatch(/result-good/);
    expect(green.replace(/\.result-good/g, "").trim()).toBe(""); // nothing else is green
    for (const selector of red.split(/[ ,]+/).filter((s) => s.startsWith("."))) {
      expect(selector, selector).toMatch(/error|result-bad|save-offline|save-login|save-error|badge-stopped|badge-rejected|badge-deactivated/);
    }
    expect(colour("--danger", "dark")).not.toBe(colour("--danger", "light"));
    expect(colour("--success", "dark")).not.toBe(colour("--success", "light"));
  });
});

describe("text is easy to read in BOTH themes: WCAG AA (4.5 : 1 for normal text)", () => {
  // [text colour, background it is used on, where]
  const pairs: [string, string, string][] = [
    ["--text", "--surface", "body text on cards"],
    ["--text", "--bg", "body text on the page"],
    ["--text", "--surface-tint", "text on a tint"],
    ["--text", "--surface-soft", "text on a soft section"],
    ["--heading", "--surface", "headings"],
    ["--heading", "--bg", "headings on the page"],
    ["--heading", "--surface-strong", "'marking' badge"],
    ["--muted", "--surface", "secondary text on cards"],
    ["--muted", "--bg", "secondary text on the page"],
    ["--muted", "--surface-tint", "secondary text on a tint"],
    ["--muted", "--surface-soft", "secondary text in soft boxes"],
    ["--link", "--surface", "links on cards"],
    ["--link", "--bg", "links on the page"],
    ["--link", "--surface-tint", "links on a hover tint"],
    ["--on-primary", "--primary", "button text"],
    ["--on-primary", "--primary-hover", "button text on hover"],
    ["--on-primary", "--brand", "the solid 'done' badge"],
    ["--ink", "--surface", "nav, ghost buttons, numbers"],
    ["--ink", "--surface-tint", "table headings, 'queued' badge"],
    ["--ink", "--surface-soft", "numbers in soft tiles"],
    ["--ink", "--surface-strong", "violet text on a strong tint"],
    ["--ink-soft", "--surface", "'partly right' marks, 'saved' bar, provisional badge"],
    ["--ink-soft", "--surface-tint", "'saving' bar"],
    ["--danger", "--surface", "wrong answers, errors"],
    ["--danger", "--danger-bg", "error boxes"],
    ["--success", "--surface", "correct answers"],
    // the /admin/personalize gradients sit right behind text that is on the bare page
    ...(["dawn", "dusk", "lilac"] as const).flatMap((g) =>
      (["a", "b"] as const).flatMap((stop) =>
        (["--text", "--muted", "--heading", "--link"] as const).map((fg): [string, string, string] => [fg, `--grad-${g}-${stop}`, `${fg} on the ${g} gradient`]),
      ),
    ),
  ];

  for (const theme of themes) {
    for (const [fg, bg, where] of pairs) {
      it(`${theme}: ${where} (${fg} on ${bg})`, () => {
        const ratio = contrast(colour(fg, theme), colour(bg, theme));
        expect(ratio, `${ratio.toFixed(2)} : 1`).toBeGreaterThanOrEqual(4.5);
      });
    }

    it(`${theme}: the focus ring, chart colour, borders and accents are visible against cards (3 : 1 for interface parts)`, () => {
      for (const name of ["--focus-outline", "--chart", "--accent", "--brand"]) {
        const ratio = contrast(colour(name, theme), colour("--surface", theme));
        expect(ratio, `${name} ${ratio.toFixed(2)} : 1`).toBeGreaterThanOrEqual(3);
      }
    });
  }
});

describe("the light / dark switch", () => {
  const layout = read("app/layout.tsx");
  const toggle = read("components/ThemeToggle.tsx");

  it("a tiny script in <head> sets the theme BEFORE the page paints (no flash); first-time visitors get light", () => {
    expect(layout).toMatch(/<head>\s*<script dangerouslySetInnerHTML=\{\{ __html: THEME_SCRIPT \}\} \/>/);
    const script = /const THEME_SCRIPT = `([^`]*)`/.exec(layout)?.[1] ?? "";
    expect(script).toContain('localStorage.getItem("dis-theme")');
    expect(script).toMatch(/^try\{.*\}catch\(e\)\{\}$/); // storage blocked: the site still works
    expect(script).toContain('setAttribute("data-theme","dark")');
    expect(script).not.toMatch(/matchMedia|prefers-color-scheme/); // default is light, not the computer's setting
    expect(script.length).toBeLessThan(260); // tiny
    expect(layout).toContain("suppressHydrationWarning"); // the script changes <html> before React starts
  });

  it("the script really does what the test says (run it on a fake page)", () => {
    const script = /const THEME_SCRIPT = `([^`]*)`/.exec(layout)?.[1] ?? "";
    const run = (stored: string | null, blocked = false, siteDefault: string | null = null) => {
      const attributes: Record<string, string> = {};
      const fake = {
        localStorage: { getItem: () => { if (blocked) throw new Error("blocked"); return stored; } },
        document: {
          documentElement: {
            setAttribute: (k: string, v: string) => (attributes[k] = v),
            getAttribute: (k: string) => (k === "data-default-theme" ? siteDefault : null),
          },
        },
      };
      new Function("localStorage", "document", script)(fake.localStorage, fake.document);
      return attributes;
    };
    expect(run(null)).toEqual({}); // first visit: light
    expect(run("light")).toEqual({});
    expect(run("dark")).toEqual({ "data-theme": "dark" });
    expect(run(null, true)).toEqual({}); // blocked storage: no crash, light
    // the site's default theme (/admin/personalize, written on <html data-default-theme>) applies only without an own choice
    expect(run(null, false, "dark")).toEqual({ "data-theme": "dark" });
    expect(run(null, true, "dark")).toEqual({ "data-theme": "dark" });
    expect(run("light", false, "dark")).toEqual({}); // the visitor's own choice wins
    expect(run("dark", false, "light")).toEqual({ "data-theme": "dark" });
    expect(layout).toMatch(/data-default-theme=\{site\.defaultTheme\}/);
  });

  it("the button is a real <button> with a label that says what it will do, in the header of every page", () => {
    expect(toggle).toContain('type="button"');
    expect(toggle).toContain("Switch to light mode");
    expect(toggle).toContain("Switch to dark mode");
    expect(toggle).toMatch(/aria-label=\{label\}/);
    expect(toggle).toMatch(/<svg[\s\S]*theme-icon-moon[\s\S]*<svg[\s\S]*theme-icon-sun/); // inline icons, no library
    expect(toggle).not.toMatch(/from\s+["'](?!react["'])[^"']*(icon|lucide|heroicons|fontawesome|feather)/i);
    expect(layout).toMatch(/<header className="site-header">[\s\S]*<ThemeToggle \/>[\s\S]*<\/header>/); // the root layout wraps login and register too
    expect(layout.indexOf("<ThemeToggle />")).toBeLessThan(layout.indexOf("<main"));
  });

  it("the choice is remembered, and every storage access is protected by try/catch", () => {
    expect(toggle).toContain('const KEY = "dis-theme"');
    expect(toggle).toMatch(/try\s*\{\s*localStorage\.setItem\(KEY[\s\S]*?\}\s*catch/);
    const storageCalls = (toggle.match(/localStorage\./g) ?? []).length;
    expect(storageCalls).toBe(1);
  });

  it("works with the keyboard and is easy to tap: visible focus ring, at least 40px (2.5rem), bigger on phones", () => {
    const rule = /\.theme-toggle\s*\{([^}]*)\}/.exec(withoutComments)?.[1] ?? "";
    const rem = (prop: string, text: string) => Number(new RegExp(`${prop}:\\s*([\\d.]+)rem`).exec(text)?.[1]);
    expect(rem("width", rule)).toBeGreaterThanOrEqual(2.5);
    expect(rem("height", rule)).toBeGreaterThanOrEqual(2.5);
    expect(withoutComments).toMatch(/\.theme-toggle:focus-visible\s*\{[^}]*outline:\s*3px solid var\(--focus-ring\)/);
    const phone = /@media\s*\(max-width:\s*640px\)\s*\{([\s\S]*)\n\}/.exec(withoutComments)?.[1] ?? "";
    expect(phone).toMatch(/\.theme-toggle\s*\{[^}]*width:\s*2\.75rem[^}]*height:\s*2\.75rem/); // 44px on phones
  });

  it("the sun shows in dark mode and the moon in light mode, chosen by CSS from the attribute", () => {
    // both icons are always in the button (stacked) so one can turn and fade into the other; the hidden one has opacity 0
    expect(withoutComments).toMatch(/\.theme-icon-moon\s*\{\s*opacity:\s*1/);
    expect(withoutComments).toMatch(/\.theme-icon-sun\s*\{\s*opacity:\s*0/);
    expect(withoutComments).toMatch(/:root\[data-theme="dark"\] \.theme-icon-moon\s*\{\s*opacity:\s*0/);
    expect(withoutComments).toMatch(/:root\[data-theme="dark"\] \.theme-icon-sun\s*\{\s*opacity:\s*1/);
  });

  it("the icon rotates and fades smoothly into the other one (a transition on opacity AND a turn)", () => {
    const iconRule = /\.theme-toggle svg\s*\{([^}]*)\}/.exec(withoutComments)?.[1] ?? "";
    expect(iconRule).toMatch(/position:\s*absolute/); // stacked, so both can be visible while they cross-fade
    expect(iconRule).toMatch(/transition:[^;]*transform[^;]*opacity/);
    const seconds = Number(/transform\s+([\d.]+)s/.exec(iconRule)?.[1]);
    expect(seconds).toBeGreaterThanOrEqual(0.3);
    expect(seconds).toBeLessThanOrEqual(0.7);
    for (const rule of [/\.theme-icon-sun\s*\{([^}]*)\}/, /:root\[data-theme="dark"\] \.theme-icon-moon\s*\{([^}]*)\}/]) {
      expect(rule.exec(withoutComments)?.[1] ?? "", String(rule)).toMatch(/rotate\(-?90deg\)/); // the hidden icon waits turned a quarter
    }
  });

  it("the dark theme is only variables: it never restyles individual elements (so nothing can be forgotten)", () => {
    const darkRules = withoutComments.split("}").map((r) => r.trim()).filter((r) => r.startsWith(':root[data-theme="dark"]'));
    // the block itself, the two icon rules, and the two rules that pick the violet or the white logo file
    expect(darkRules.length).toBe(5);
    expect(darkRules.filter((r) => !/^:root\[data-theme="dark"\]\s*\{/.test(r) && !/theme-icon-(moon|sun)/.test(r) && !/img\.logo-for-(light|dark)/.test(r))).toEqual([]);
  });
});

describe("animations: CSS only, cheap, optional, and the same in both themes", () => {
  it("uses no animation library and downloads nothing for decoration", () => {
    const pkg = JSON.parse(read("package.json"));
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).join(" ");
    expect(deps).not.toMatch(/framer-motion|gsap|animejs|react-spring|lottie|motion|aos|react-transition|velocity|popmotion|icon|lucide|heroicons|fontawesome/i);
    expect(withoutComments).not.toMatch(/url\(|@import|@font-face/);
  });

  it("only animates opacity, transform and the stroke dashes (never layout), so it stays smooth on a cheap phone", () => {
    // clip-path is allowed for the theme-change wave only: it is drawn by the compositor and never moves other elements
    const allowed = new Set(["opacity", "transform", "stroke-dasharray", "stroke-dashoffset", "clip-path"]);
    const frames = [...withoutComments.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)];
    expect(frames.length).toBeGreaterThanOrEqual(5);
    for (const [, name, body] of frames) {
      for (const m of body.matchAll(/([a-z-]+)\s*:/g)) expect(allowed.has(m[1]), `@keyframes ${name} animates ${m[1]}`).toBe(true);
    }
  });

  it("has every animation that was asked for (and their colours come from variables, so they follow the theme)", () => {
    for (const piece of ["main > *", ".card:hover", ".btn:hover", ".btn:active", "input:focus", ".result-pending::before", ".save-saved", ".chart-line", ".chart-bar", ".theme-toggle:hover"]) {
      expect(withoutComments, piece).toContain(piece);
    }
    const pulse = /\.result-pending::before[^{]*\{([^}]*)\}/.exec(withoutComments)?.[1] ?? "";
    expect(pulse).toMatch(/background:\s*var\(--chart\)/);
    expect(pulse).toMatch(/animation:\s*pulse/);
  });

  it("switches ALL animation and transition off for people who ask for reduced motion", () => {
    const block = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/.exec(withoutComments)?.[1] ?? "";
    expect(block).toMatch(/animation:\s*none\s*!important/);
    expect(block).toMatch(/transition:\s*none\s*!important/);
    expect(block).toMatch(/\*/);
  });

  it('the "max" motion level exists, only runs for people who did not ask for reduced motion, and the phone gets no moving photo', () => {
    expect(withoutComments).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?:root\[data-motion="max"\] main > \*/);
    expect(withoutComments).toMatch(/@media \(prefers-reduced-motion: no-preference\) and \(min-width: 761px\) \{[\s\S]*?max-kenburns/);
    expect(withoutComments).toMatch(/@media \(prefers-reduced-motion: no-preference\) and \(hover: hover\) \{[\s\S]*?\.btn:hover/);
    // every "max" rule sits inside one of those media blocks (the only exception is the small preview in /admin/personalize)
    const outside = withoutComments.replace(/@media[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/g, "");
    expect(outside.match(/data-motion="max"/g) ?? []).toEqual([]);
  });

  it("hover lift only applies to devices that really hover (not phones)", () => {
    expect(withoutComments).toMatch(/@media\s*\(hover:\s*hover\)\s*\{[\s\S]*?\.card:hover/);
  });

  it("no JavaScript is used for decoration: the stylesheet is the only place animation is defined", () => {
    const files = [...filesUnder("app", /\.tsx?$/), ...filesUnder("components", /\.tsx?$/)];
    // no exceptions: no canvas, no requestAnimationFrame, no Web Animations, no observers
    const offenders = files.filter((f) => /\.animate\(|IntersectionObserver|animation-play-state|requestAnimationFrame/.test(read(f)));
    expect(offenders).toEqual([]);
  });
});

describe("the theme change is a circular wave from the sun / moon button (View Transitions API)", () => {
  const toggle = read("components/ThemeToggle.tsx");
  const reduced = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/.exec(withoutComments)?.[1] ?? "";

  it("the circle grows from the icon's centre to the FARTHEST corner (bottom-left when the icon is top right)", () => {
    const w = 1280;
    const h = 800;
    const [x, y] = [1200, 40]; // the button, top right
    const r = farthestCornerRadius(x, y, w, h);
    const corners = { topLeft: [0, 0], topRight: [w, 0], bottomLeft: [0, h], bottomRight: [w, h] } as const;
    const distance = (c: readonly number[]) => Math.hypot(c[0] - x, c[1] - y);
    expect(r).toBeCloseTo(distance(corners.bottomLeft), 6); // ends exactly in the bottom-left corner
    for (const c of Object.values(corners)) expect(r).toBeGreaterThanOrEqual(distance(c) - 1e-9); // so every corner is covered
    expect(farthestCornerRadius(w / 2, h / 2, w, h)).toBeCloseTo(Math.hypot(w / 2, h / 2), 6); // icon in the middle: any corner
    expect(farthestCornerRadius(0, 0, w, h)).toBeCloseTo(Math.hypot(w, h), 6); // icon in a corner: the opposite corner
  });

  it("uses document.startViewTransition, starts at the button's centre, and passes the circle to the CSS", () => {
    expect(toggle).toContain("startViewTransition");
    expect(toggle).toMatch(/getBoundingClientRect\(\)/);
    expect(toggle).toMatch(/box\.left \+ box\.width \/ 2/);
    expect(toggle).toMatch(/box\.top \+ box\.height \/ 2/);
    expect(toggle).toContain("farthestCornerRadius(");
    for (const v of ["--wave-x", "--wave-y", "--wave-r"]) expect(toggle).toContain(v);
  });

  it("switches instantly (no animation) without the API or when the visitor asked for reduced motion", () => {
    expect(toggle).toMatch(/typeof doc\.startViewTransition !== "function"/);
    expect(toggle).toContain('matchMedia("(prefers-reduced-motion: reduce)")');
    expect(toggle).toMatch(/if \(typeof doc\.startViewTransition !== "function" \|\| reduceMotion\) \{\s*apply\(\);[^\n]*\n\s*return;/);
    expect(reduced).toMatch(/::view-transition-new\(\*\)\s*\{\s*animation:\s*none\s*!important/); // and CSS agrees
  });

  it("the animation itself is a CSS keyframe: a clip-path circle at the button, 0.5 to 0.7 s, smooth ease", () => {
    const frames = /@keyframes\s+theme-wave\s*\{((?:[^{}]|\{[^{}]*\})*)\}/.exec(withoutComments)?.[1] ?? "";
    expect(frames).toMatch(/from\s*\{[^}]*clip-path:\s*circle\(0px at var\(--wave-x[^)]*\)\s*var\(--wave-y/);
    expect(frames).toMatch(/to\s*\{[^}]*clip-path:\s*circle\(var\(--wave-r[^)]*\)\s*at var\(--wave-x/);
    const rule = /::view-transition-new\(root\)\s*\{([^}]*)\}/.exec(withoutComments.split("\n").filter((l) => l.includes("theme-wave")).join("\n"))?.[1] ?? "";
    expect(rule).toMatch(/animation:\s*theme-wave\s+[\d.]+s\s+cubic-bezier\(/);
    const seconds = Number(/theme-wave\s+([\d.]+)s/.exec(rule)?.[1]);
    expect(seconds).toBeGreaterThanOrEqual(0.5);
    expect(seconds).toBeLessThanOrEqual(0.7);
    expect(withoutComments).toMatch(/::view-transition-old\(root\),\s*::view-transition-new\(root\)\s*\{\s*animation:\s*none/); // no default cross-fade
  });

  it("the button stays above the wave, so the icon's own turn-and-fade can be seen while the wave spreads", () => {
    expect(/\.theme-toggle\s*\{([^}]*)\}/.exec(withoutComments)?.[1] ?? "").toMatch(/view-transition-name:\s*theme-toggle/);
    expect(withoutComments).toMatch(/::view-transition-old\(theme-toggle\)\s*\{\s*display:\s*none/);
  });

  it("is plain browser features: no library, and the animation is defined in the stylesheet (not by JavaScript)", () => {
    expect(toggle).not.toMatch(/\.animate\(|requestAnimationFrame|setTimeout|setInterval/);
    expect(toggle).not.toMatch(/from\s+["'](?!react["']|@\/lib\/theme-wave["'])[^"']+["']/);
  });
});

describe("the logo is used exactly as it is, in both themes", () => {
  const original = path.join(ROOT, "design/dis-logo.png");

  it("the official file is in design/ and the site serves a byte-for-byte copy", () => {
    expect(fs.existsSync(original)).toBe(true);
    expect(Buffer.compare(fs.readFileSync(original), fs.readFileSync(path.join(ROOT, "public/dis-logo.png")))).toBe(0);
  });

  it("the favicon is a resized copy of the logo (a PNG that Next.js serves as the site icon)", () => {
    const icon = fs.readFileSync(path.join(ROOT, "app/icon.png"));
    expect(icon.subarray(1, 4).toString()).toBe("PNG");
    expect(icon.length).toBeLessThan(fs.readFileSync(original).length);
  });

  it("the header, the login page and the register page show it; the school name is next to it and in the titles and footer", () => {
    // the default logo and name live in lib/site-settings.ts; /admin/personalize can change them
    const settingsLib = read("lib/site-settings.ts");
    expect(settingsLib).toContain("ORIGINAL_LOGO_URL = `/dis-logo.png?v=${LOGO_VERSION}`");
    expect(settingsLib).toContain("DARK_LOGO_URL = `/dis-logo-white.png?v=${LOGO_VERSION}`");
    expect(settingsLib).toContain('SCHOOL_NAME_DEFAULT = "Dombit International School"');
    const layout = read("app/layout.tsx");
    expect(layout).toMatch(/<SchoolMark site=\{site\}[^>]*className="brand-logo"/);
    expect(layout).toMatch(/template:\s*`%s · \$\{school\}`/);
    expect(layout).toMatch(/<span className="brand-name">\{site\.schoolName\}<\/span>/);
    expect(layout).toMatch(/<footer[\s\S]*\{site\.schoolName\}[\s\S]*Cambridge University Press/);
    for (const page of ["app/login/page.tsx", "app/register/page.tsx"]) {
      expect(read(page), page).toMatch(/<SchoolMark site=\{site\}/);
      expect(read(page), page).toContain("{site.schoolName}");
    }
  });

  it("nothing redraws, recolours or inverts the logo: no SVG copy, no filter, no blend mode", () => {
    expect(filesUnder("app", /logo.*\.svg$/i)).toEqual([]);
    expect(filesUnder("components", /logo/i)).toEqual([]);
    expect(withoutComments).not.toMatch(/(?:background|content|mask|border-image)[a-z-]*\s*:[^;]*(?:logo|svg|data:)/i);
    // "mix-blend-mode: normal" blends nothing; the theme wave needs it so its two page pictures simply stack
    // the ONE allowed filter: blur(var(--bg-blur)) on the background-photo layer (/admin/personalize), nothing else
    const BG_PHOTO_RULE = /:root\[data-bg="photo"\] body::before\s*\{[^}]*\}/g;
    const photoRules = withoutComments.match(BG_PHOTO_RULE) ?? [];
    const filtered = photoRules.filter((r) => /filter\s*:/.test(r));
    expect(filtered.length).toBe(1);
    expect(filtered[0]).toMatch(/filter:\s*blur\(var\(--bg-blur\)\);/);
    expect(filtered[0].replace(/filter:\s*blur\(var\(--bg-blur\)\);/, "")).not.toMatch(/filter/);
    const rest = withoutComments.replace(BG_PHOTO_RULE, "");
    expect(rest).not.toMatch(/filter\s*:|backdrop-filter|invert\(|mix-blend-mode\s*:(?!\s*normal\b)|hue-rotate/);
    expect(withoutComments).not.toMatch(/backdrop-filter|invert\(|hue-rotate|grayscale\(|sepia\(|brightness\(|contrast\(/);
    for (const m of withoutComments.matchAll(/([^{}]*)\{[^{}]*mix-blend-mode[^{}]*\}/g)) expect(m[1], "blend mode outside the theme wave").toMatch(/::view-transition-(old|new)\(root\)/);
  });

  it("DARK mode: the logo sits on a light rounded badge (its dark part would vanish on a dark page); light mode shows it bare", () => {
    expect(colour("--tile-bg", "light")).toBe("transparent");
    expect(light.get("--tile-pad")).toBe("0");
    expect(light.get("--tile-pad-lg")).toBe("0");
    const badge = colour("--tile-bg", "dark");
    expect(badge).toMatch(/^#[0-9a-f]{6}$/);
    expect(luminance(badge)).toBeGreaterThan(0.85); // a pale badge
    expect(contrast("#260844", badge)).toBeGreaterThan(12); // the logo's dark triangle is clearly visible on it
    expect(contrast("#623697", badge)).toBeGreaterThan(5.5); // and so is the main violet
    expect(parseFloat(dark.get("--tile-pad") ?? "0")).toBeGreaterThan(0);
    expect(parseFloat(dark.get("--tile-pad-lg") ?? "0")).toBeGreaterThan(0);
    // The logo touches its own edges, so ANY rounding would cut its sharp corners: light mode must not round it at all.
    expect(light.get("--tile-radius")).toBe("0");
    expect(light.get("--tile-radius-lg")).toBe("0");
    expect(parseFloat(dark.get("--tile-radius") ?? "0")).toBeGreaterThan(0);
    expect(withoutComments).toMatch(/\.brand-logo\s*\{[^}]*border-radius:\s*var\(--tile-radius\)/);
    expect(withoutComments).toMatch(/\.auth-logo img\s*\{[^}]*border-radius:\s*var\(--tile-radius-lg\)/);
    // both places the logo appears use the badge variables
    expect(withoutComments).toMatch(/\.brand-logo\s*\{[^}]*background:\s*var\(--tile-bg\)[^}]*padding:\s*var\(--tile-pad\)[^}]*border-radius/);
    expect(withoutComments).toMatch(/\.auth-logo img\s*\{[^}]*background:\s*var\(--tile-bg\)[^}]*padding:\s*var\(--tile-pad-lg\)[^}]*border-radius/);
    expect(withoutComments).toMatch(/\.brand-logo\s*\{[^}]*box-sizing:\s*content-box/); // the padding must not shrink the picture
  });

  it("the violets in the light palette really are the logo's own colours (read from the picture's pixels)", () => {
    const { width, height, rgba } = decodePng(fs.readFileSync(original));
    const pixel = (x: number, y: number) => {
      const i = (y * width + x) * 4;
      return `#${[0, 1, 2].map((k) => rgba[i + k].toString(16).padStart(2, "0")).join("")}`;
    };
    expect(width).toBe(814);
    expect(height).toBe(551);
    expect(pixel(320, 30)).toBe(colour("--violet-600")); // the big violet D
    expect(pixel(350, 250)).toBe(colour("--violet-950")); // the dark triangle
  });

  it("the white logo (dark mode) is the supplied file byte for byte, and the violet one is the same drawing in the two brand colours", () => {
    const whiteFile = path.join(ROOT, "design/dis-logo-white.png");
    expect(Buffer.compare(fs.readFileSync(whiteFile), fs.readFileSync(path.join(ROOT, "public/dis-logo-white.png")))).toBe(0);
    const white = decodePng(fs.readFileSync(whiteFile));
    const violet = decodePng(fs.readFileSync(original));
    expect([white.width, white.height]).toEqual([violet.width, violet.height]);
    let same = 0;
    let total = 0;
    for (let i = 0; i < white.rgba.length; i += 4) {
      if (white.rgba[i + 3] < 250) continue; // only the solid pixels (edges are blended)
      total++;
      const w = white.rgba[i];
      const hex = `#${[0, 1, 2].map((k) => violet.rgba[i + k].toString(16).padStart(2, "0")).join("")}`;
      // white -> brand violet, the light-grey triangle -> the dark violet; same transparency everywhere
      if (w >= 250 ? hex === colour("--violet-600") : w <= 210 ? hex === colour("--violet-950") : true) same++;
      expect(violet.rgba[i + 3]).toBe(white.rgba[i + 3]);
    }
    expect(total).toBeGreaterThan(50_000);
    expect(same).toBe(total);
  });

  it("the logo markup carries BOTH files for the original logo (CSS shows one per theme), and ONE picture for an uploaded logo", () => {
    const original = renderToStaticMarkup(createElement(SchoolMark, { site: { logoImageId: null }, width: 60, height: 40, className: "brand-logo" }));
    expect(original).toContain(`src="${ORIGINAL_LOGO_URL}"`);
    expect(original).toContain(`src="${DARK_LOGO_URL}"`);
    expect(original).toMatch(/class="brand-logo logo-official logo-for-light"/);
    expect(original).toMatch(/class="brand-logo logo-official logo-for-dark"/);
    const uploaded = renderToStaticMarkup(createElement(SchoolMark, { site: { logoImageId: 7 }, width: 60, height: 40, className: "brand-logo" }));
    expect(uploaded.match(/<img/g)?.length).toBe(1);
    expect(uploaded).not.toContain("logo-for-");
    // CSS: the dark-mode picture is hidden unless the theme is dark, and the light one is hidden in dark mode
    expect(withoutComments).toMatch(/:root img\.logo-for-dark\s*\{\s*display:\s*none/);
    expect(withoutComments).toMatch(/:root\[data-theme="dark"\] img\.logo-for-dark\s*\{\s*display:\s*block/);
    expect(withoutComments).toMatch(/:root\[data-theme="dark"\] img\.logo-for-light\s*\{\s*display:\s*none/);
  });
});

describe("past-paper pictures keep a white frame in both themes (never inverted or filtered)", () => {
  it("question and mark-scheme pictures use the white picture frame variable in both themes", () => {
    expect(colour("--picture-frame", "light")).toBe("#ffffff");
    expect(colour("--picture-frame", "dark")).toBe("#ffffff");
    const rule = /\.q-image\s*\{([^}]*)\}/.exec(withoutComments)?.[1] ?? "";
    expect(rule).toMatch(/background:\s*var\(--picture-frame\)/);
    expect(rule).toMatch(/padding:/);
    expect(rule).toMatch(/border-radius:/);
    expect(rule).not.toMatch(/filter|invert|opacity|mix-blend/);
  });

  it("every picture in the markup uses the frame class (the question pictures and the teacher's scheme picture)", () => {
    const pictureFiles = [...filesUnder("app", /\.tsx$/), ...filesUnder("components", /\.tsx$/)].filter((f) => /<img\b[^>]*(?:imageUrl|scheme-image|question-images)/.test(read(f)));
    expect(pictureFiles.length).toBeGreaterThanOrEqual(2);
    for (const f of pictureFiles) {
      const tags = read(f).match(/<img\b[^>]*(?:imageUrl|scheme-image|question-images)[^>]*>/g) ?? [];
      for (const tag of tags) expect(tag, `${f}: ${tag}`).toContain('className="q-image"');
    }
  });

  it("nothing in the stylesheet can darken or invert any <img>", () => {
    expect(withoutComments).not.toMatch(/\bimg\b[^{}]*\{[^}]*(?:filter|invert|opacity|mix-blend)/);
    expect(withoutComments).not.toMatch(/\.q-image[^{}]*\{[^}]*(?:filter|invert)/);
  });
});

describe("every class the pages use has a style", () => {
  const defined = new Set([...withoutComments.matchAll(/\.([a-z][a-z0-9_-]*)/gi)].map((m) => m[1]));

  it("finds the classes (guards against reading nothing)", () => {
    expect(defined.size).toBeGreaterThan(80);
  });

  it("each literal className in the markup is defined in globals.css", () => {
    const used = new Set<string>();
    for (const f of [...filesUnder("app", /\.tsx$/), ...filesUnder("components", /\.tsx$/)]) {
      for (const m of read(f).matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
        // (a class built from a value, like `badge-${status}`, is checked separately below)
        for (const token of (m[1] ?? m[2]).replace(/[\w-]*\$\{[^}]*\}[\w-]*/g, " ").split(/\s+/)) if (/^[a-z][a-z0-9_-]*$/i.test(token)) used.add(token);
      }
    }
    expect(used.size).toBeGreaterThan(50);
    expect(used.has("theme-toggle")).toBe(true);
    expect([...used].filter((c) => !defined.has(c)).sort()).toEqual([]);
  });

  it("the classes built from a status (badges, the save bar) all exist", () => {
    for (const status of ["in_progress", "queued", "marking", "done", "provisional", "needs-review", "off", "idle", "working", "paused", "stopped"]) {
      expect(defined.has(`badge-${status}`), `badge-${status}`).toBe(true);
    }
    for (const status of ["saved", "saving", "unsaved", "offline", "login", "error"]) expect(defined.has(`save-${status}`), `save-${status}`).toBe(true);
  });

  it("the layout works on a phone: it wraps, scrolls wide tables inside the card, and has a phone breakpoint", () => {
    expect(withoutComments).toMatch(/\.header-inner\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(withoutComments).toMatch(/\.nav\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(withoutComments).toMatch(/\.card:has\(> \.table\)\s*\{\s*overflow-x:\s*auto/);
    expect(withoutComments).toMatch(/@media\s*\(max-width:\s*640px\)/);
    expect(read("app/layout.tsx")).toContain("width: \"device-width\"");
  });
});

// --- a tiny PNG reader (8-bit RGBA / RGB, no interlacing), enough to read the logo's pixels ---------------------------
function decodePng(buffer: Buffer): { width: number; height: number; rgba: Uint8Array } {
  expect(buffer.subarray(1, 4).toString()).toBe("PNG");
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 4;
  const idat: Buffer[] = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString();
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const [bitDepth, colourType, , , interlace] = [data[8], data[9], data[10], data[11], data[12]];
      expect(bitDepth).toBe(8);
      expect(interlace).toBe(0);
      expect([2, 6]).toContain(colourType);
      channels = colourType === 6 ? 4 : 3;
    } else if (type === "IDAT") idat.push(data);
    offset += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? line[x - channels] : 0;
      const b = previous[x];
      const c = x >= channels ? previous[x - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[x] = (line[x] + add) & 255;
    }
    for (let x = 0; x < width; x++) {
      for (let k = 0; k < 3; k++) out[(y * width + x) * 4 + k] = line[x * channels + k];
      out[(y * width + x) * 4 + 3] = channels === 4 ? line[x * channels + 3] : 255;
    }
    previous = line;
  }
  return { width, height, rgba: out };
}
