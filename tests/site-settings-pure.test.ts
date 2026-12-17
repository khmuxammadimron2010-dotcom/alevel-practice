// "Personalize your website": the pure, client-safe part (lib/site-settings.ts). No database, no browser.
//  - clampSettings never trusts its input
//  - minVeil is real contrast maths: at the minimum every text colour on the bare page is AA over a black AND a white
//    photo pixel, in BOTH themes, and one point lower it is not
//  - every accent preset is AA in both themes
//  - settingsCss is ONLY custom properties and nothing typed by a person can reach it
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AA_TEXT,
  ACCENT_OPTIONS,
  ACCENT_PRESETS,
  BACKGROUND_OPTIONS,
  BLUR_MAX,
  DEFAULT_SETTINGS,
  SCHOOL_NAME_DEFAULT,
  SCHOOL_NAME_MAX,
  THEME_COLOURS,
  VEIL_WARNING_MARGIN,
  WELCOME_MAX,
  accentContrast,
  blend,
  clampSettings,
  contrastRatio,
  htmlAttributes,
  minVeil,
  settingsCss,
  siteBackgroundUrls,
  siteLogoUrl,
  veilKeepsAA,
  type SiteSettings,
} from "../lib/site-settings";

const ROOT = path.resolve(__dirname, "..");
const css = fs.readFileSync(path.join(ROOT, "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const block = (re: RegExp) => new Map([...(re.exec(css)?.[1] ?? "").matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()] as const));
const lightVars = block(/:root\s*\{([\s\S]*?)\n\}/);
const darkVars = block(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/);
function cssColour(name: string, theme: "light" | "dark"): string {
  const get = (n: string) => (theme === "dark" ? darkVars.get(n) ?? lightVars.get(n) : lightVars.get(n)) ?? "";
  let v = get(name);
  for (let i = 0; i < 5; i++) {
    const ref = /^var\((--[a-z0-9-]+)\)$/.exec(v);
    if (!ref) break;
    v = get(ref[1]);
  }
  return v.toLowerCase();
}

const with_ = (patch: Partial<SiteSettings>): SiteSettings => ({ ...DEFAULT_SETTINGS, ...patch });

describe("clampSettings never trusts its input", () => {
  it("the defaults survive unchanged and give no warning", () => {
    const { settings, warnings } = clampSettings(DEFAULT_SETTINGS);
    expect(settings).toEqual(DEFAULT_SETTINGS);
    expect(warnings).toEqual([]);
    expect(DEFAULT_SETTINGS.veil).toBeGreaterThanOrEqual(minVeil(DEFAULT_SETTINGS.background) + VEIL_WARNING_MARGIN);
  });

  it("an empty or junk object becomes the defaults", () => {
    expect(clampSettings({}).settings).toEqual(DEFAULT_SETTINGS);
    expect(clampSettings(null as never).settings).toEqual(DEFAULT_SETTINGS);
    expect(clampSettings("x" as never).settings).toEqual(DEFAULT_SETTINGS);
  });

  it("unknown choices fall back to the default", () => {
    const { settings } = clampSettings({ background: "video", accent: "red", defaultTheme: "blue", animations: "fast", corners: "round", shadows: "hard" });
    expect(settings.background).toBe(DEFAULT_SETTINGS.background);
    expect(settings.accent).toBe(DEFAULT_SETTINGS.accent);
    expect(settings.defaultTheme).toBe("light");
    expect(settings.animations).toBe("normal");
    expect(settings.corners).toBe("rounded");
    expect(settings.shadows).toBe("soft");
    // and every listed option is accepted as it is
    for (const o of BACKGROUND_OPTIONS.filter((x) => x.value !== "upload")) expect(clampSettings({ background: o.value }).settings.background).toBe(o.value);
    for (const o of ACCENT_OPTIONS) expect(clampSettings({ accent: o.value }).settings.accent).toBe(o.value);
    expect(clampSettings({ animations: "max" }).settings.animations).toBe("max"); // the full-show motion level
    expect(htmlAttributes(with_({ animations: "max" }))["data-motion"]).toBe("max");
    expect(clampSettings({ defaultTheme: "dark", animations: "off", corners: "sharp", shadows: "none" }).settings).toMatchObject({ defaultTheme: "dark", animations: "off", corners: "sharp", shadows: "none" });
  });

  it("text is trimmed, control and invisible characters are removed, lengths are capped, an empty school name is the default", () => {
    expect(clampSettings({ schoolName: "  Dombit\u0000 ‮International​  School \n" }).settings.schoolName).toBe("Dombit International School");
    expect(clampSettings({ schoolName: "   " }).settings.schoolName).toBe(SCHOOL_NAME_DEFAULT);
    expect(clampSettings({ schoolName: 42 }).settings.schoolName).toBe(SCHOOL_NAME_DEFAULT);
    expect(Array.from(clampSettings({ schoolName: "x".repeat(500) }).settings.schoolName)).toHaveLength(SCHOOL_NAME_MAX);
    expect(Array.from(clampSettings({ welcomeLine: "é".repeat(500) }).settings.welcomeLine)).toHaveLength(WELCOME_MAX);
    expect(clampSettings({ welcomeLine: "" }).settings.welcomeLine).toBe(""); // an empty welcome line is allowed (hidden)
    expect(clampSettings({ welcomeLine: "Hi\tthere\r\nall" }).settings.welcomeLine).toBe("Hi there all");
  });

  it("the veil is clamped to [minVeil(background), 100] with a warning; close to the minimum also warns", () => {
    const min = minVeil("school");
    const low = clampSettings({ background: "school", veil: 10 });
    expect(low.settings.veil).toBe(min);
    expect(low.warnings.join(" ")).toMatch(/raised/);
    expect(clampSettings({ background: "school", veil: 400 }).settings.veil).toBe(100);
    expect(clampSettings({ background: "school", veil: min + 1 }).warnings.join(" ")).toMatch(/close to the lowest/);
    expect(clampSettings({ background: "school", veil: min + VEIL_WARNING_MARGIN }).warnings).toEqual([]);
    expect(clampSettings({ background: "none", veil: 0 }).settings.veil).toBe(0);
    expect(clampSettings({ background: "gradient-dusk", veil: -5 }).settings.veil).toBe(0);
    expect(clampSettings({ background: "school", veil: "abc" }).settings.veil).toBe(DEFAULT_SETTINGS.veil);
    expect(clampSettings({ background: "school", veil: "95" }).settings.veil).toBe(95);
    expect(clampSettings({ background: "school", veil: Number.NaN }).settings.veil).toBe(DEFAULT_SETTINGS.veil);
  });

  it("blur is a whole number from 0 to 12", () => {
    expect(clampSettings({ blur: 3.6 }).settings.blur).toBe(4);
    expect(clampSettings({ blur: -1 }).settings.blur).toBe(0);
    expect(clampSettings({ blur: 99 }).settings.blur).toBe(BLUR_MAX);
    expect(clampSettings({ blur: "1e9" }).settings.blur).toBe(DEFAULT_SETTINGS.blur);
  });

  it("picture ids are positive whole numbers or null; 'my own picture' without a picture falls back to plain", () => {
    for (const bad of [0, -3, 1.5, "1; DROP TABLE users", "abc", {}, [], Number.MAX_VALUE, true]) {
      expect(clampSettings({ logoImageId: bad }).settings.logoImageId, String(bad)).toBeNull();
    }
    expect(clampSettings({ logoImageId: "7" }).settings.logoImageId).toBe(7);
    const noPicture = clampSettings({ background: "upload", backgroundImageId: null });
    expect(noPicture.settings.background).toBe("none");
    expect(noPicture.warnings.length).toBeGreaterThan(0);
    expect(clampSettings({ background: "upload", backgroundImageId: 12, veil: 95 }).settings).toMatchObject({ background: "upload", backgroundImageId: 12 });
  });
});

describe("minVeil: real WCAG maths over worst-case photo pixels, in both themes", () => {
  const textsOnPage = (theme: "light" | "dark") => [THEME_COLOURS[theme].text, THEME_COLOURS[theme].muted, THEME_COLOURS[theme].heading];

  it("at the minimum, body text, muted text and headings reach 4.5 : 1 over a black and a white pixel in both themes", () => {
    const v = minVeil("upload");
    expect(v).toBe(minVeil("school"));
    expect(v).toBeGreaterThan(50);
    expect(v).toBeLessThan(100);
    for (const theme of ["light", "dark"] as const) {
      for (const pixel of ["#000000", "#ffffff"]) {
        const page = blend(THEME_COLOURS[theme].veil, pixel, v);
        for (const text of textsOnPage(theme)) expect(contrastRatio(text, page), `${theme} ${text} over ${pixel}`).toBeGreaterThanOrEqual(AA_TEXT);
      }
    }
    expect(veilKeepsAA(v)).toBe(true);
  });

  it("one point below the minimum some text fails somewhere (so the minimum is not a guess)", () => {
    const v = minVeil("school") - 1;
    expect(veilKeepsAA(v)).toBe(false);
    const fails = (["light", "dark"] as const).some((theme) =>
      ["#000000", "#ffffff"].some((pixel) => textsOnPage(theme).some((t) => contrastRatio(t, blend(THEME_COLOURS[theme].veil, pixel, v)) < AA_TEXT)),
    );
    expect(fails).toBe(true);
  });

  it("links of every accent preset are also readable on the bare page at the minimum", () => {
    const v = minVeil("school");
    for (const theme of ["light", "dark"] as const) {
      for (const pixel of ["#000000", "#ffffff"]) {
        const page = blend(THEME_COLOURS[theme].veil, pixel, v);
        for (const [key, p] of Object.entries(ACCENT_PRESETS)) expect(contrastRatio(p[theme].link, page), `${key} ${theme}`).toBeGreaterThanOrEqual(AA_TEXT);
      }
    }
  });

  it("no picture and the gradients need no veil (the gradient colours are checked in tests/design.test.ts)", () => {
    for (const bg of ["none", "gradient-dawn", "gradient-dusk", "gradient-lilac"] as const) expect(minVeil(bg)).toBe(0);
  });

  it("the colours the maths uses are the stylesheet's own (and the veil colour is the page colour)", () => {
    for (const theme of ["light", "dark"] as const) {
      const t = THEME_COLOURS[theme];
      expect(t.text).toBe(cssColour("--text", theme));
      expect(t.muted).toBe(cssColour("--muted", theme));
      expect(t.heading).toBe(cssColour("--heading", theme));
      expect(t.bg).toBe(cssColour("--bg", theme));
      expect(t.surface).toBe(cssColour("--surface", theme));
      expect(t.surfaceTint).toBe(cssColour("--surface-tint", theme));
      expect(t.onPrimary).toBe(cssColour("--on-primary", theme));
      expect(t.veil).toBe(cssColour("--veil-color", theme));
    }
  });
});

describe("accent presets", () => {
  it("there are 5, the first is the exact logo violet #623697, and the 'logo' preset is the stylesheet's own palette", () => {
    expect(Object.keys(ACCENT_PRESETS).sort()).toEqual(ACCENT_OPTIONS.map((o) => o.value).sort());
    expect(ACCENT_PRESETS.logo.light.primary).toBe("#623697");
    const map = { brand: "--brand", primary: "--primary", primaryHover: "--primary-hover", link: "--link", accent: "--accent", chart: "--chart", focusOutline: "--focus-outline" } as const;
    for (const theme of ["light", "dark"] as const) {
      for (const [key, variable] of Object.entries(map)) expect(ACCENT_PRESETS.logo[theme][key as keyof typeof map], `${theme} ${variable}`).toBe(cssColour(variable, theme));
    }
  });

  for (const key of Object.keys(ACCENT_PRESETS) as (keyof typeof ACCENT_PRESETS)[]) {
    it(`"${key}" keeps AA in both themes (white on buttons, links on cards / page / tint, 3 : 1 interface parts)`, () => {
      const r = accentContrast(key);
      expect(r.minimum).toBe(4.5);
      expect(r.light).toBeGreaterThanOrEqual(4.5);
      expect(r.dark).toBeGreaterThanOrEqual(4.5);
      expect(r.ok).toBe(true);
      for (const theme of ["light", "dark"] as const) {
        const p = ACCENT_PRESETS[key][theme];
        for (const c of [p.brand, p.primary, p.primaryHover, p.link, p.accent, p.chart, p.focusOutline]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
        expect(p.focusRing).toMatch(/^rgba\(\d{1,3}, \d{1,3}, \d{1,3}, 0?\.\d+\)$/);
        // still violet-family (blue and red above green), never a random colour
        for (const c of [p.brand, p.link, p.chart]) {
          const [r2, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
          expect(b, `${key} ${theme} ${c}`).toBeGreaterThan(g);
          expect(r2, `${key} ${theme} ${c}`).toBeGreaterThan(g);
        }
      }
    });
  }
});

describe("settingsCss: custom properties only, and nothing typed can get in", () => {
  /** Every declaration in the CSS (asserting the exact outer shape on the way). */
  function declarations(text: string): string[] {
    const m = /^@media screen\{:root:root\{([^{}]*)\}:root:root\[data-theme="dark"\]\{([^{}]*)\}\}$/.exec(text);
    expect(m, text).not.toBeNull();
    return [...m![1].split(";"), ...m![2].split(";")].filter(Boolean);
  }

  it("is only custom property declarations, for every combination of choices", () => {
    for (const background of BACKGROUND_OPTIONS.map((o) => o.value)) {
      for (const accent of ACCENT_OPTIONS.map((o) => o.value)) {
        for (const extra of [{}, { corners: "sharp", shadows: "none" }] as Partial<SiteSettings>[]) {
          const text = settingsCss(with_({ background, accent, backgroundImageId: 5, veil: 95, ...extra }));
          for (const d of declarations(text)) expect(d).toMatch(/^--[a-z-]+:[^;{}<>]+$/);
        }
      }
    }
  });

  it("sets the accent, veil, blur, picture addresses, and (when chosen) sharp corners and no shadows", () => {
    const text = settingsCss(with_({ accent: "plum", veil: 95, blur: 7, corners: "sharp", shadows: "none" }));
    expect(text).toContain(`--primary:${ACCENT_PRESETS.plum.light.primary}`);
    expect(text).toContain(`--primary:${ACCENT_PRESETS.plum.dark.primary}`);
    expect(text).toContain("--veil:95");
    expect(text).toContain("--bg-blur:7px");
    expect(text).toContain('--site-bg-image:url("/backgrounds/dombit-school.webp")');
    expect(text).toContain('--site-bg-image-small:url("/backgrounds/dombit-school-small.webp")');
    expect(text).toContain("--radius:2px");
    expect(text).toContain("--radius-sm:2px");
    expect(text.match(/--shadow-md:none/g)).toHaveLength(2); // both themes
    const plain = settingsCss(with_({ background: "none" }));
    expect(plain).toContain("--site-bg-image:none");
    expect(plain).not.toContain("--radius");
    expect(plain).not.toContain("--shadow");
    expect(settingsCss(with_({ background: "upload", backgroundImageId: 12, veil: 95 }))).toContain('--site-bg-image:url("/api/site-images/12?size=full&v=12")');
  });

  it("the school name and welcome line never go into the CSS, so '</style>' in them cannot break out", () => {
    const evil = "</style><script>alert(1)</script>";
    const text = settingsCss(with_({ schoolName: evil, welcomeLine: `${evil} }:root{--x:url(javascript:1)` }));
    expect(text).not.toMatch(/[<>]/);
    expect(text).not.toMatch(/script|alert|javascript/i);
    expect(text).toBe(settingsCss(DEFAULT_SETTINGS)); // exactly the same as with the default name
  });

  it("forged values from outside (unknown accent, odd numbers, odd ids) are cleaned before they are written", () => {
    const forged = { ...DEFAULT_SETTINGS, accent: "x;}body{display:none" as never, veil: "1;color:red" as never, blur: "4px)" as never, background: "upload" as const, backgroundImageId: '1") }</style>' as never };
    const text = settingsCss(forged);
    for (const d of declarations(text)) expect(d).toMatch(/^--[a-z-]+:[^;{}<>]+$/);
    expect(text).not.toMatch(/display|color:red|style/);
  });
});

describe("addresses and <html> attributes", () => {
  it("background addresses are only our own paths", () => {
    expect(siteBackgroundUrls(with_({ background: "school" }))).toEqual({ full: "/backgrounds/dombit-school.webp", small: "/backgrounds/dombit-school-small.webp" });
    expect(siteBackgroundUrls(with_({ background: "upload", backgroundImageId: 9 }))).toEqual({ full: "/api/site-images/9?size=full&v=9", small: "/api/site-images/9?size=small&v=9" });
    expect(siteBackgroundUrls(with_({ background: "upload", backgroundImageId: null }))).toBeNull();
    expect(siteBackgroundUrls(with_({ background: "gradient-dawn" }))).toBeNull();
    expect(siteBackgroundUrls(with_({ background: "none" }))).toBeNull();
  });

  it("the logo is the original file unless a PNG was uploaded", () => {
    expect(siteLogoUrl(DEFAULT_SETTINGS)).toMatch(/^\/dis-logo\.png\?v=\d+$/);
    expect(siteLogoUrl(with_({ logoImageId: 4 }))).toBe("/api/site-images/4?size=full&v=4");
  });

  it("htmlAttributes gives the background kind, motion, corners and shadows", () => {
    expect(htmlAttributes(DEFAULT_SETTINGS)).toEqual({ "data-bg": "photo", "data-motion": "normal", "data-corners": "rounded", "data-shadows": "soft" });
    expect(htmlAttributes(with_({ background: "gradient-lilac", animations: "off", corners: "sharp", shadows: "none" }))).toEqual({ "data-bg": "gradient-lilac", "data-motion": "off", "data-corners": "sharp", "data-shadows": "none" });
    expect(htmlAttributes(with_({ background: "none", animations: "reduced" }))["data-bg"]).toBe("none");
    expect(htmlAttributes(with_({ background: "upload", backgroundImageId: null }))["data-bg"]).toBe("none");
  });

  it("the module stays client-safe (no Node or database imports: the admin page's live preview imports it)", () => {
    const src = fs.readFileSync(path.join(ROOT, "lib/site-settings.ts"), "utf8");
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(src).not.toMatch(/require\(|process\.|node:/);
  });
});
