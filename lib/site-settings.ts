// Site personalisation ("Personalize your website", /admin/personalize): the PURE, client-safe part.
// No database, no Node imports: the admin page's live preview imports this too.
//
// CONTRACT (shared by the core agent and the admin-page agent; keep names and signatures stable):
//  - SiteSettings / DEFAULT_SETTINGS / option lists below.
//  - clampSettings(raw)      -> { settings, warnings }  (never trusts input; clamps veil/blur so text stays WCAG AA)
//  - settingsCss(settings)   -> string of CSS (`:root{...} :root[data-theme="dark"]{...}`) with ONLY custom properties
//  - htmlAttributes(settings)-> data-* attributes for <html> (motion, corners, shadows, background kind)
//  - minVeil(background)     -> the lowest veil % allowed for that background
//  - accentContrast(accent)  -> contrast ratios of the accent against white text / page backgrounds in both themes

export type BackgroundKind = "none" | "school" | "gradient-dawn" | "gradient-dusk" | "gradient-lilac" | "upload";
export type AccentKey = "logo" | "deep" | "bright" | "plum" | "indigo";
export type ThemeChoice = "light" | "dark";
export type MotionChoice = "normal" | "reduced" | "off" | "max";
export type CornerChoice = "rounded" | "sharp";
export type ShadowChoice = "soft" | "none";
/** Built-in icon designs for the student / teacher logo, or "upload" (an uploaded 256x256 picture). */
export type RoleLogoChoice = "icon-1" | "icon-2" | "icon-3" | "upload";
export const ROLE_LOGO_CHOICES = ["icon-1", "icon-2", "icon-3", "upload"] as const;

export interface SiteSettings {
  background: BackgroundKind;
  /** site_images.id of the uploaded background (only used when background = "upload"). */
  backgroundImageId: number | null;
  /** 0..100: how strongly the white-violet (light) / deep-violet (dark) veil covers a photo. */
  veil: number;
  /** 0..12 px blur of the photo behind content-heavy pages. */
  blur: number;
  accent: AccentKey;
  schoolName: string;
  welcomeLine: string;
  defaultTheme: ThemeChoice;
  animations: MotionChoice;
  corners: CornerChoice;
  shadows: ShadowChoice;
  /** site_images.id of an uploaded PNG logo; null = the original DIS logo (/dis-logo.png). */
  logoImageId: number | null;
  /** The picture shown for every student / teacher who has no visible personal picture. */
  studentLogo: RoleLogoChoice;
  /** site_images.id (kind student_logo) used when studentLogo = "upload". */
  studentLogoImageId: number | null;
  teacherLogo: RoleLogoChoice;
  teacherLogoImageId: number | null;
  /** May students / teachers add their own picture (switches; off = stored pictures are kept but never shown). */
  personalPicturesStudents: boolean;
  personalPicturesTeachers: boolean;
  /** Changes on every save (used as ?v= cache-buster for images). */
  version: number;
}

export const SCHOOL_NAME_DEFAULT = "Dombit International School";
export const SCHOOL_NAME_MAX = 80;
export const WELCOME_MAX = 160;
export const VEIL_MAX = 100;
export const BLUR_MAX = 12;

export const BACKGROUND_OPTIONS: { value: BackgroundKind; label: string }[] = [
  { value: "none", label: "None (plain)" },
  { value: "school", label: "School photo" },
  { value: "gradient-dawn", label: "Gradient: violet dawn" },
  { value: "gradient-dusk", label: "Gradient: violet dusk" },
  { value: "gradient-lilac", label: "Gradient: soft lilac" },
  { value: "upload", label: "My own picture" },
];

export const ACCENT_OPTIONS: { value: AccentKey; label: string }[] = [
  { value: "logo", label: "Logo violet (#623697)" },
  { value: "deep", label: "Deep violet" },
  { value: "bright", label: "Bright violet" },
  { value: "plum", label: "Plum" },
  { value: "indigo", label: "Indigo violet" },
];

export const DEFAULT_SETTINGS: SiteSettings = {
  background: "school",
  backgroundImageId: null,
  veil: 93, // the photo minimum is 88 (computed by minVeil); 93 stays clear of the "close to the minimum" warning
  blur: 4,
  accent: "logo",
  schoolName: SCHOOL_NAME_DEFAULT,
  welcomeLine: "Welcome back! Log in to practise AS and A Level questions.",
  defaultTheme: "light",
  animations: "normal",
  corners: "rounded",
  shadows: "soft",
  logoImageId: null,
  studentLogo: "icon-1",
  studentLogoImageId: null,
  teacherLogo: "icon-1",
  teacherLogoImageId: null,
  personalPicturesStudents: false,
  personalPicturesTeachers: false,
  version: 0,
};

// --- implemented by the core agent (signatures are the contract) ---------------------------------------------

export interface ClampResult {
  settings: SiteSettings;
  /** Plain-English warnings for the admin, e.g. "The veil is close to the lowest readable value." */
  warnings: string[];
}

// ---------------------------------------------------------------------------------------------------------------
// Colour maths (WCAG 2.x). Plain numbers, no DOM, so the client preview and the tests can use it.
// ---------------------------------------------------------------------------------------------------------------

type Rgb = [number, number, number]; // 0..255, sRGB (gamma-encoded, the space browsers blend in)

function hexToRgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

/** WCAG relative luminance of an sRGB colour (#rrggbb or [r, g, b] 0..255). */
export function relativeLuminance(colour: string | Rgb): number {
  const rgb = typeof colour === "string" ? hexToRgb(colour) : colour;
  const [r, g, b] = rgb.map((v) => v / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio (1..21) between two colours. */
export function contrastRatio(a: string | Rgb, b: string | Rgb): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** `top` painted at `percent` % opacity over `bottom` (normal blending in sRGB, as browsers do). */
export function blend(top: string | Rgb, bottom: string | Rgb, percent: number): Rgb {
  const t = typeof top === "string" ? hexToRgb(top) : top;
  const b = typeof bottom === "string" ? hexToRgb(bottom) : bottom;
  const a = Math.min(1, Math.max(0, percent / 100));
  return [0, 1, 2].map((i) => t[i] * a + b[i] * (1 - a)) as Rgb;
}

export const AA_TEXT = 4.5; // normal-size text
export const AA_UI = 3; // focus rings, chart lines, other interface parts

/**
 * The fixed palette values the maths needs (copies of app/globals.css; tests/site-settings-pure.test.ts checks they
 * still match the stylesheet). `veil` is the colour of the veil layer (--veil-color) in that theme.
 */
export const THEME_COLOURS = {
  light: { text: "#2b1d44", muted: "#655a7c", heading: "#260844", bg: "#f9f6fd", surface: "#ffffff", surfaceTint: "#f0e9f9", onPrimary: "#ffffff", veil: "#f9f6fd" },
  dark: { text: "#ece6f8", muted: "#b9acd1", heading: "#f7f3ff", bg: "#140a22", surface: "#1f1233", surfaceTint: "#2b1b47", onPrimary: "#ffffff", veil: "#140a22" },
} as const;

/** The accent variables one preset sets, per theme. */
export interface AccentPalette {
  brand: string;
  primary: string;
  primaryHover: string;
  link: string;
  accent: string;
  chart: string;
  focusOutline: string;
  /** rgba() glow behind focused fields */
  focusRing: string;
}

/**
 * The violet presets. "logo" is exactly the stylesheet's own palette (#623697 = the logo's main violet).
 * Every preset keeps white button text, links on cards / the page and the focus ring at WCAG AA in BOTH themes
 * (accentContrast below computes it; a test asserts every preset passes).
 */
export const ACCENT_PRESETS: Record<AccentKey, { light: AccentPalette; dark: AccentPalette }> = {
  logo: {
    light: { brand: "#623697", primary: "#623697", primaryHover: "#3f1c6e", link: "#623697", accent: "#8058b3", chart: "#623697", focusOutline: "#623697", focusRing: "rgba(98, 54, 151, 0.28)" },
    dark: { brand: "#7c4dc9", primary: "#7c4dc9", primaryHover: "#6b3bb8", link: "#c9b0f7", accent: "#9b7ae0", chart: "#a98af0", focusOutline: "#b79af3", focusRing: "rgba(169, 138, 240, 0.38)" },
  },
  deep: {
    light: { brand: "#4a2380", primary: "#4a2380", primaryHover: "#2f1257", link: "#4a2380", accent: "#6b44a3", chart: "#4a2380", focusOutline: "#4a2380", focusRing: "rgba(74, 35, 128, 0.3)" },
    dark: { brand: "#7a4acc", primary: "#7a4acc", primaryHover: "#6538b5", link: "#c3a8f5", accent: "#9573dc", chart: "#a385ec", focusOutline: "#b293f0", focusRing: "rgba(163, 133, 236, 0.38)" },
  },
  bright: {
    light: { brand: "#7240b8", primary: "#7240b8", primaryHover: "#552c93", link: "#6a37b0", accent: "#8f63d0", chart: "#7240b8", focusOutline: "#7240b8", focusRing: "rgba(114, 64, 184, 0.28)" },
    dark: { brand: "#8452d6", primary: "#8452d6", primaryHover: "#7040c2", link: "#d2bbfb", accent: "#a684ea", chart: "#b294f5", focusOutline: "#c0a4f8", focusRing: "rgba(178, 148, 245, 0.38)" },
  },
  plum: {
    light: { brand: "#7a2d7f", primary: "#7a2d7f", primaryHover: "#561b5a", link: "#7a2d7f", accent: "#9a4fa0", chart: "#7a2d7f", focusOutline: "#7a2d7f", focusRing: "rgba(122, 45, 127, 0.28)" },
    dark: { brand: "#9c41a2", primary: "#9c41a2", primaryHover: "#83318a", link: "#eab3ef", accent: "#c27bc8", chart: "#d08fd6", focusOutline: "#dc9fe1", focusRing: "rgba(208, 143, 214, 0.38)" },
  },
  indigo: {
    light: { brand: "#4b3aa8", primary: "#4b3aa8", primaryHover: "#33268a", link: "#4b3aa8", accent: "#6a5bc4", chart: "#4b3aa8", focusOutline: "#4b3aa8", focusRing: "rgba(75, 58, 168, 0.28)" },
    dark: { brand: "#6655d8", primary: "#6655d8", primaryHover: "#4b3bb8", link: "#bfb5f8", accent: "#8f82e6", chart: "#a196ee", focusOutline: "#b1a7f3", focusRing: "rgba(161, 150, 238, 0.38)" },
  },
};

/**
 * Contrast of one accent preset. `light` / `dark` = the LOWEST text contrast in that theme (white text on the button,
 * its hover and the solid brand badge; links on cards, the page and a tint). `minimum` = 4.5 (AA). `ok` also requires
 * the focus ring, chart, accent and brand to reach 3 : 1 against cards (interface parts).
 */
export function accentContrast(accent: AccentKey): { light: number; dark: number; minimum: number; ok: boolean } {
  const preset = ACCENT_PRESETS[accent] ?? ACCENT_PRESETS.logo;
  const textMin = (theme: "light" | "dark") => {
    const p = preset[theme];
    const t = THEME_COLOURS[theme];
    return Math.min(
      contrastRatio(t.onPrimary, p.primary),
      contrastRatio(t.onPrimary, p.primaryHover),
      contrastRatio(t.onPrimary, p.brand),
      contrastRatio(p.link, t.surface),
      contrastRatio(p.link, t.bg),
      contrastRatio(p.link, t.surfaceTint),
    );
  };
  const uiOk = (theme: "light" | "dark") => {
    const p = preset[theme];
    const t = THEME_COLOURS[theme];
    return [p.focusOutline, p.chart, p.accent, p.brand].every((c) => contrastRatio(c, t.surface) >= AA_UI);
  };
  const light = textMin("light");
  const dark = textMin("dark");
  return { light, dark, minimum: AA_TEXT, ok: light >= AA_TEXT && dark >= AA_TEXT && uiOk("light") && uiOk("dark") };
}

// ---------------------------------------------------------------------------------------------------------------
// The veil: how much the white-violet (light) / deep-violet (dark) layer must cover a PHOTO so text on the bare page
// stays readable. We cannot know the photo's pixels, so we assume the worst: somewhere the photo is pure black and
// somewhere pure white. The text that sits directly on the page (body text, secondary "muted" text, headings and the
// links of every accent preset) must reach 4.5 : 1 over BOTH, in BOTH themes.
// ---------------------------------------------------------------------------------------------------------------

const WORST_PIXELS = ["#000000", "#ffffff"] as const;

/** True when every text colour on the bare page meets AA over a worst-case photo under a `veil` % veil, in both themes. */
export function veilKeepsAA(veil: number): boolean {
  for (const theme of ["light", "dark"] as const) {
    const t = THEME_COLOURS[theme];
    const texts = [t.text, t.muted, t.heading, ...Object.values(ACCENT_PRESETS).map((p) => p[theme].link)];
    for (const pixel of WORST_PIXELS) {
      const page = blend(t.veil, pixel, veil);
      if (texts.some((c) => contrastRatio(c, page) < AA_TEXT)) return false;
    }
  }
  return true;
}

let photoMinVeilCache: number | null = null;
function photoMinVeil(): number {
  if (photoMinVeilCache === null) {
    let v = 0;
    while (v < VEIL_MAX && !veilKeepsAA(v)) v++;
    photoMinVeilCache = v;
  }
  return photoMinVeilCache;
}

/**
 * The lowest veil % allowed. "none" has no picture; the gradients are built from pale (light) / very dark (dark)
 * violets that already pass AA on their own (tests/design.test.ts checks them), so the veil is optional there.
 * A photo ("school" / "upload") needs the computed worst-case minimum.
 */
export function minVeil(background: BackgroundKind): number {
  return background === "school" || background === "upload" ? photoMinVeil() : 0;
}

/** Warn when the veil is less than this many points above its minimum. */
export const VEIL_WARNING_MARGIN = 5;

// ---------------------------------------------------------------------------------------------------------------
// Cleaning untrusted input (the admin's form, or a row read back from the database).
// ---------------------------------------------------------------------------------------------------------------

const BACKGROUNDS = BACKGROUND_OPTIONS.map((o) => o.value);
const ACCENTS = ACCENT_OPTIONS.map((o) => o.value);

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** Control characters, invisible formatting and direction marks: never wanted in a name or a welcome line. */
// (Built from numeric ranges so the source file itself contains no invisible characters.)
const UNWANTED_RANGES: [number, number][] = [
  [0x00, 0x1f], [0x7f, 0x9f], [0xad, 0xad], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0xfeff, 0xfeff], [0xfff9, 0xfffb],
];
const hex4 = (n: number) => n.toString(16).padStart(4, "0");
const UNWANTED_CHARS = new RegExp(`[${UNWANTED_RANGES.map(([a, b]) => "\\u" + hex4(a) + "-\\u" + hex4(b)).join("")}]`, "g");

/** Trim, turn control / invisible characters into spaces, collapse runs of spaces, cut to `max` characters. */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(UNWANTED_CHARS, " ").replace(/\s+/g, " ").trim();
  return Array.from(cleaned).slice(0, max).join("").trim();
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(value)) return Number(value.trim());
  return null;
}

function toId(value: unknown): number | null {
  const n = toNumber(value);
  return n !== null && Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Never trusts its input: every field is checked, unknown values fall back to the defaults, numbers are clamped. */
export function clampSettings(raw: Partial<Record<keyof SiteSettings, unknown>>): ClampResult {
  const input = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof SiteSettings, unknown>>;
  const warnings: string[] = [];
  const d = DEFAULT_SETTINGS;

  let background = pick(input.background, BACKGROUNDS, d.background);
  const backgroundImageId = toId(input.backgroundImageId);
  if (background === "upload" && backgroundImageId === null) {
    warnings.push("No picture has been uploaded yet, so the plain background is used.");
    background = "none";
  }
  const photo = background === "school" || background === "upload";

  const schoolName = cleanText(input.schoolName, SCHOOL_NAME_MAX) || SCHOOL_NAME_DEFAULT;
  const welcomeLine = typeof input.welcomeLine === "string" ? cleanText(input.welcomeLine, WELCOME_MAX) : d.welcomeLine; // "" = no line

  const lowest = minVeil(background);
  const veilIn = toNumber(input.veil);
  let veil = Math.min(VEIL_MAX, Math.max(0, veilIn === null ? d.veil : Math.round(veilIn)));
  if (veil < lowest) {
    if (veilIn !== null) warnings.push(`The veil was raised to ${lowest}% so text stays readable over the picture.`);
    veil = lowest;
  } else if (photo && veil < lowest + VEIL_WARNING_MARGIN) {
    warnings.push(`The veil is close to the lowest readable value (${lowest}%). Text over a busy photo may be harder to read.`);
  }

  const blurIn = toNumber(input.blur);
  const blur = blurIn === null ? d.blur : Math.min(BLUR_MAX, Math.max(0, Math.round(blurIn)));

  // role logos: an unknown choice -> the default icon; "upload" without a valid image id -> the default icon
  const roleLogo = (choiceIn: unknown, idIn: unknown, who: string) => {
    let choice = pick(choiceIn, ROLE_LOGO_CHOICES, "icon-1" as RoleLogoChoice);
    const imageId = toId(idIn);
    if (choice === "upload" && imageId === null) {
      warnings.push(`No ${who} logo picture has been uploaded yet, so the built-in icon is used.`);
      choice = "icon-1";
    }
    return { choice, imageId };
  };
  const studentLogo = roleLogo(input.studentLogo, input.studentLogoImageId, "student");
  const teacherLogo = roleLogo(input.teacherLogo, input.teacherLogoImageId, "teacher");

  const versionIn = toNumber(input.version);
  const version = versionIn !== null && Number.isSafeInteger(versionIn) && versionIn >= 0 ? versionIn : 0;

  return {
    settings: {
      background,
      backgroundImageId,
      veil,
      blur,
      accent: pick(input.accent, ACCENTS, d.accent),
      schoolName,
      welcomeLine,
      defaultTheme: pick(input.defaultTheme, ["light", "dark"] as const, d.defaultTheme),
      animations: pick(input.animations, ["normal", "reduced", "off", "max"] as const, d.animations),
      corners: pick(input.corners, ["rounded", "sharp"] as const, d.corners),
      shadows: pick(input.shadows, ["soft", "none"] as const, d.shadows),
      logoImageId: toId(input.logoImageId),
      studentLogo: studentLogo.choice,
      studentLogoImageId: studentLogo.imageId,
      teacherLogo: teacherLogo.choice,
      teacherLogoImageId: teacherLogo.imageId,
      personalPicturesStudents: input.personalPicturesStudents === true,
      personalPicturesTeachers: input.personalPicturesTeachers === true,
      version,
    },
    warnings,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Turning settings into addresses, CSS variables and <html> attributes.
// ---------------------------------------------------------------------------------------------------------------

/** The school photo prepared by scripts/prepare-backgrounds.mjs (served from public/backgrounds/). */
export const SCHOOL_BACKGROUND = { full: "/backgrounds/dombit-school.webp", small: "/backgrounds/dombit-school-small.webp" } as const;
/** Bump when the logo files change: the files are cached for a week, a new ?v= makes browsers fetch the new ones. */
export const LOGO_VERSION = 2;
/** The official logo, violet (LIGHT mode). The white version for DARK mode is DARK_LOGO_URL (see components/SchoolMark.tsx). */
export const ORIGINAL_LOGO_URL = `/dis-logo.png?v=${LOGO_VERSION}`;
export const DARK_LOGO_URL = `/dis-logo-white.png?v=${LOGO_VERSION}`;

/** Address of a stored site image (app/api/site-images/[id]). A stored image never changes, so its id is also the ?v=. */
export function siteImageUrl(id: number, size: "full" | "small"): string {
  const safe = Number.isSafeInteger(id) && id > 0 ? id : 0;
  return `/api/site-images/${safe}?size=${size === "small" ? "small" : "full"}&v=${safe}`;
}

/** The photo behind the page, or null for no photo ("none", gradients, or "upload" without a picture). */
export function siteBackgroundUrls(settings: SiteSettings): { full: string; small: string } | null {
  if (settings.background === "school") return { full: SCHOOL_BACKGROUND.full, small: SCHOOL_BACKGROUND.small };
  if (settings.background === "upload" && settings.backgroundImageId) {
    return { full: siteImageUrl(settings.backgroundImageId, "full"), small: siteImageUrl(settings.backgroundImageId, "small") };
  }
  return null;
}

/** The logo in the header: the uploaded PNG, or the original DIS logo file (never altered). */
export function siteLogoUrl(settings: SiteSettings): string {
  return settings.logoImageId ? siteImageUrl(settings.logoImageId, "full") : ORIGINAL_LOGO_URL;
}

/** Only our own generated paths reach CSS, and anything but [A-Za-z0-9/._?=&-] is removed, so nothing can break out. */
function cssUrl(path: string): string {
  const safe = path.replace(/[^A-Za-z0-9/._?=&-]/g, "");
  return safe.startsWith("/") ? `url("${safe}")` : "none";
}

function accentVars(p: AccentPalette): string[] {
  return [
    `--brand:${p.brand}`,
    `--primary:${p.primary}`,
    `--primary-hover:${p.primaryHover}`,
    `--link:${p.link}`,
    `--accent:${p.accent}`,
    `--chart:${p.chart}`,
    `--focus-outline:${p.focusOutline}`,
    `--focus-ring:${p.focusRing}`,
  ];
}

/**
 * The site-wide CSS for these settings: ONLY custom property declarations (no element rules, and no user text: the
 * school name and welcome line never go into CSS). `:root:root` is used so these values win over the stylesheet's own
 * `:root` blocks whatever order the two load in. Wrapped in `@media screen` so a printed report keeps the stylesheet's
 * ink-on-paper colours.
 */
export function settingsCss(settings: SiteSettings): string {
  const { settings: s } = clampSettings(settings as unknown as Partial<Record<keyof SiteSettings, unknown>>);
  const preset = ACCENT_PRESETS[s.accent] ?? ACCENT_PRESETS.logo;
  const urls = siteBackgroundUrls(s);
  const shadowsOff = s.shadows === "none" ? ["--shadow-sm:none", "--shadow-md:none", "--shadow-lg:none"] : [];
  const light = [
    ...accentVars(preset.light),
    `--veil:${s.veil}`,
    `--bg-blur:${s.blur}px`,
    `--site-bg-image:${urls ? cssUrl(urls.full) : "none"}`,
    `--site-bg-image-small:${urls ? cssUrl(urls.small) : "none"}`,
    ...(s.corners === "sharp" ? ["--radius:2px", "--radius-sm:2px"] : []),
    ...shadowsOff,
  ];
  const dark = [...accentVars(preset.dark), ...shadowsOff];
  const css = `@media screen{:root:root{${light.join(";")}}:root:root[data-theme="dark"]{${dark.join(";")}}}`;
  return css.replace(/[<>]/g, ""); // belt and braces: nothing can ever close the <style> tag
}

/** What the <html> element gets: background kind, motion, corners and shadows (the stylesheet reads these). */
export function htmlAttributes(settings: SiteSettings): Record<string, string> {
  const { settings: s } = clampSettings(settings as unknown as Partial<Record<keyof SiteSettings, unknown>>);
  const bg = siteBackgroundUrls(s) ? "photo" : s.background.startsWith("gradient-") ? s.background : "none";
  return { "data-bg": bg, "data-motion": s.animations, "data-corners": s.corners, "data-shadows": s.shadows };
}

