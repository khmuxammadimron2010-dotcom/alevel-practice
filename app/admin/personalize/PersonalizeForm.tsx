"use client";
// The "Personalize your website" form with a LIVE PREVIEW (Hakimov only; the page and every action check requireAdmin).
// This file never touches the database: it calls the server actions in app/actions/personalize.ts and posts pictures to
// ./upload/route.ts. The preview uses the SAME pure helpers the real site uses (lib/site-settings.ts), scoped to the preview box.
//
// No inline style attributes (a test forbids them): every value the preview needs is written into one small <style> element
// whose rules only apply inside .pz-preview (custom properties, plus the photo / veil / blur of the preview box itself).
import Link from "next/link";
import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { AvatarPreview, type AvatarIconKey } from "@/components/AvatarPreview";
import {
  ACCENT_OPTIONS,
  BACKGROUND_OPTIONS,
  BLUR_MAX,
  SCHOOL_NAME_MAX,
  VEIL_MAX,
  WELCOME_MAX,
  accentContrast,
  clampSettings,
  minVeil,
  settingsCss,
  type AccentKey,
  type BackgroundKind,
  type SiteSettings,
} from "@/lib/site-settings";
import { SchoolMark } from "@/components/SchoolMark";
import { resetPersonalizeAction, savePersonalizeAction, type PersonalizeState } from "@/app/actions/personalize";

const initialState: PersonalizeState = {};

type UploadKind = "background" | "logo" | "student_logo" | "teacher_logo";
const ROLE_ICONS: { value: AvatarIconKey; label: string }[] = [
  { value: "icon-1", label: "Icon 1" },
  { value: "icon-2", label: "Icon 2" },
  { value: "icon-3", label: "Icon 3" },
];
const ROLE_WORD = { student: "Student", teacher: "Teacher" } as const;

/**
 * Re-targets the site's settings CSS (written for `:root:root`, see settingsCss) at one element:
 * `:root[data-theme="dark"]` -> `<darkScope>` and `:root` -> `<scope>`. The result still only holds custom properties.
 */
function scoped(css: string, scope: string, darkScope: string): string {
  const DARK = "\u0000dark\u0000";
  return css
    .split(":root:root").join(":root")
    .split(':root[data-theme="dark"]').join(DARK)
    .split(":root").join(scope)
    .split(DARK).join(darkScope);
}

/**
 * The preview box's photo, veil and blur. They read the SAME variables the real site gets from settingsCss
 * (--site-bg-image-small, --veil, --bg-blur), so the rules themselves never change and hold no colour.
 */
const PREVIEW_LAYERS =
  ".pz-preview .pz-pv-photo{background-image:var(--site-bg-image-small);filter:blur(var(--bg-blur));}" +
  ".pz-preview .pz-pv-veil{opacity:calc(var(--veil) / 100);}" +
  '.pz-preview[data-pz-bg="none"] .pz-pv-veil{opacity:0;}';

/**
 * The site's own palette (both themes), read from the stylesheets the page already loaded, re-targeted at the preview box.
 * This lets the preview show light OR dark whatever theme the admin page itself is in, without copying any colour into the code.
 */
function readBasePalette(skip: Node | null): string {
  let light = "";
  let dark = "";
  for (const sheet of Array.from(document.styleSheets)) {
    if (skip && sheet.ownerNode === skip) continue;
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // a stylesheet from another site cannot be read; ours always can
    }
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSStyleRule)) continue;
      const selector = rule.selectorText.replace(/\s+/g, "");
      const target = selector === ":root" ? "light" : selector === ':root[data-theme="dark"]' ? "dark" : null;
      if (!target) continue;
      let decls = "";
      for (let i = 0; i < rule.style.length; i++) {
        const name = rule.style[i];
        if (name.startsWith("--") || name === "color-scheme") decls += `${name}:${rule.style.getPropertyValue(name)};`;
      }
      if (target === "light") light += decls;
      else dark += decls;
    }
  }
  return `.pz-preview{${light}}.pz-preview[data-theme="dark"]{${dark}}`;
}

function ratio(n: number): string {
  return `${n.toFixed(1)} : 1`;
}

export function PersonalizeForm({ initial, schoolPhotoReady }: { initial: SiteSettings; schoolPhotoReady: boolean }) {
  const [draft, setDraft] = useState<SiteSettings>(initial);
  // The last logo that was uploaded (so "My uploaded logo" can be chosen again after trying the original one).
  const [uploadedLogoId, setUploadedLogoId] = useState<number | null>(initial.logoImageId);
  const [previewTheme, setPreviewTheme] = useState<"light" | "dark">(initial.defaultTheme);
  const [confirmReset, setConfirmReset] = useState(false);
  const [basePalette, setBasePalette] = useState("");
  const [upload, setUpload] = useState<{ kind: UploadKind; busy: boolean; error?: string; done?: string } | null>(null);
  // The master switch is not stored by itself: it is "on" when at least one role switch is on (see lib/avatar-contract.ts).
  const [master, setMaster] = useState(initial.personalPicturesStudents || initial.personalPicturesTeachers);
  const studentFileRef = useRef<HTMLInputElement>(null);
  const teacherFileRef = useRef<HTMLInputElement>(null);
  const styleRef = useRef<HTMLStyleElement>(null);
  const bgFileRef = useRef<HTMLInputElement>(null);
  const logoFileRef = useRef<HTMLInputElement>(null);

  const [saveState, saveAction, saving] = useActionState(savePersonalizeAction, initialState);
  const [resetState, resetAction, resetting] = useActionState(async () => resetPersonalizeAction(), initialState);

  // After a save or a reset, show what the server REALLY stored (it clamps again).
  useEffect(() => {
    if (saveState.settings) setDraft(saveState.settings);
  }, [saveState]);
  useEffect(() => {
    if (resetState.settings) {
      setDraft(resetState.settings);
      setConfirmReset(false);
    }
  }, [resetState]);

  // Read the site's palette once the page's stylesheets are there.
  useEffect(() => {
    setBasePalette(readBasePalette(styleRef.current));
  }, []);

  // The same clamp the server runs: the preview never shows something the server would refuse.
  const { settings: shown, warnings } = useMemo(() => clampSettings(draft), [draft]);
  const lowestVeil = minVeil(draft.background);


  const previewCss = useMemo(() => {
    const parts = [basePalette, scoped(settingsCss(shown), ".pz-preview", '.pz-preview[data-theme="dark"]')];
    // Each accent swatch carries the site variables for ITS accent, so the swatch can paint itself with var(--primary).
    for (const a of ACCENT_OPTIONS) {
      parts.push(scoped(settingsCss({ ...shown, accent: a.value }), `.pz-swatch-${a.value}`, `:root[data-theme="dark"] .pz-swatch-${a.value}`));
    }
    parts.push(PREVIEW_LAYERS);
    return parts.join("\n");
  }, [basePalette, shown]);

  const set = <K extends keyof SiteSettings>(key: K, value: SiteSettings[K]) => setDraft((d) => ({ ...d, [key]: value }));

  function chooseBackground(value: BackgroundKind) {
    // Raise the veil to the lowest readable value for the new background (the clamp would do it anyway).
    setDraft((d) => ({ ...d, background: value, veil: Math.max(d.veil, minVeil(value)) }));
  }

  function chooseMaster(on: boolean) {
    setMaster(on);
    // Master off switches both role switches off (and unchecks them); master on starts with both on.
    setDraft((d) => ({ ...d, personalPicturesStudents: on, personalPicturesTeachers: on }));
  }

  async function sendPicture(kind: UploadKind) {
    const roleLogo = kind === "student_logo" || kind === "teacher_logo";
    const limit = roleLogo ? 1024 * 1024 : 3 * 1024 * 1024;
    const limitText = roleLogo ? "1 MB" : "3 MB";
    const input =
      kind === "background" ? bgFileRef.current : kind === "logo" ? logoFileRef.current : kind === "student_logo" ? studentFileRef.current : teacherFileRef.current;
    const file = input?.files?.[0];
    if (!file) {
      setUpload({ kind, busy: false, error: "Please choose a picture first." });
      return;
    }
    if (file.size > limit) {
      setUpload({ kind, busy: false, error: `That picture is bigger than ${limitText}. Please choose a smaller one.` });
      return;
    }
    setUpload({ kind, busy: true });
    try {
      const body = new FormData();
      body.set("kind", kind);
      body.set("file", file);
      const res = await fetch(`/admin/personalize/upload?kind=${kind}`, { method: "POST", body });
      const isJson = res.headers.get("content-type")?.includes("application/json");
      const data = (isJson ? await res.json() : {}) as { id?: number; version?: number; error?: string };
      if (!res.ok || typeof data.id !== "number") {
        setUpload({ kind, busy: false, error: data.error ?? "The upload failed. Please try again." });
        return;
      }
      const id = data.id;
      const version = typeof data.version === "number" ? data.version : undefined;
      if (kind === "background") {
        setDraft((d) => ({ ...d, background: "upload", backgroundImageId: id, veil: Math.max(d.veil, minVeil("upload")), version: version ?? d.version }));
      } else if (kind === "student_logo") {
        setDraft((d) => ({ ...d, studentLogo: "upload", studentLogoImageId: id, version: version ?? d.version }));
      } else if (kind === "teacher_logo") {
        setDraft((d) => ({ ...d, teacherLogo: "upload", teacherLogoImageId: id, version: version ?? d.version }));
      } else {
        setUploadedLogoId(id);
        setDraft((d) => ({ ...d, logoImageId: id, version: version ?? d.version }));
      }
      if (input) input.value = "";
      setUpload({
        kind,
        busy: false,
        done:
          kind === "background"
            ? "Picture uploaded. It is now the site background."
            : kind === "logo"
              ? "Logo uploaded. It is now shown on the site."
              : `${kind === "student_logo" ? "Student" : "Teacher"} logo uploaded. It is now shown for every ${kind === "student_logo" ? "student" : "teacher"} without a picture of their own.`,
      });
    } catch {
      setUpload({ kind, busy: false, error: "Could not upload the picture. Check your connection and try again." });
    }
  }

  const uploadMessage = (kind: UploadKind) =>
    upload?.kind === kind ? (
      upload.busy ? (
        <p className="muted" role="status">Uploading…</p>
      ) : upload.error ? (
        <p className="error" role="alert">{upload.error}</p>
      ) : upload.done ? (
        <p className="success" role="status">{upload.done}</p>
      ) : null
    ) : null;

  return (
    <div className="pz-layout">
      {/* Only custom properties and the preview box's own photo / veil / blur; every selector starts inside the preview. */}
      <style ref={styleRef}>{previewCss}</style>

      <form action={saveAction} className="form pz-form">
        {/* ---------- background ---------- */}
        <fieldset className="choices pz-group">
          <legend>Background</legend>
          <div className="pz-options">
            {BACKGROUND_OPTIONS.map((o) => (
              <label key={o.value} className="choice pz-option">
                <input
                  type="radio"
                  name="background"
                  value={o.value}
                  checked={draft.background === o.value}
                  onChange={() => chooseBackground(o.value)}
                />
                {o.label}
              </label>
            ))}
          </div>
          {draft.background === "school" && !schoolPhotoReady && (
            <p className="notice-amber">The school photo files are missing on this server, so visitors see the plain background instead.</p>
          )}
          {draft.background === "upload" && (
            <div className="pz-upload">
              <label className="pz-file">
                <span>Your picture (JPEG, PNG or WebP, up to 3 MB)</span>
                <input ref={bgFileRef} type="file" accept="image/jpeg,image/png,image/webp" aria-describedby="pz-bg-help" />
              </label>
              <button type="button" className="btn btn-small" disabled={upload?.busy} onClick={() => sendPicture("background")}>
                {upload?.busy && upload.kind === "background" ? "Uploading…" : "Upload picture"}
              </button>
              <p id="pz-bg-help" className="muted pz-help">
                The picture is used as soon as it is uploaded. {draft.backgroundImageId === null && "No picture uploaded yet."}
              </p>
              {uploadMessage("background")}
            </div>
          )}

          <label className="pz-range">
            <span className="pz-range-head">
              <span>Veil (how much the picture is softened)</span>
              <output className="pz-value" htmlFor="pz-veil">{shown.veil}%</output>
            </span>
            <input
              id="pz-veil"
              type="range"
              name="veil"
              min={lowestVeil}
              max={VEIL_MAX}
              step={1}
              value={Math.max(draft.veil, lowestVeil)}
              onChange={(e) => set("veil", Number(e.target.value))}
              disabled={draft.background === "none"}
              aria-describedby="pz-veil-help"
            />
            <span id="pz-veil-help" className="muted pz-help">
              Lowest allowed for this background: {lowestVeil}% (below that, text would be hard to read).
            </span>
          </label>

          <label className="pz-range">
            <span className="pz-range-head">
              <span>Blur of the picture</span>
              <output className="pz-value" htmlFor="pz-blur">{shown.blur} px</output>
            </span>
            <input
              id="pz-blur"
              type="range"
              name="blur"
              min={0}
              max={BLUR_MAX}
              step={1}
              value={draft.blur}
              onChange={(e) => set("blur", Number(e.target.value))}
              disabled={draft.background === "none"}
            />
          </label>
          {draft.background === "none" && <input type="hidden" name="veil" value={shown.veil} />}
          {draft.background === "none" && <input type="hidden" name="blur" value={shown.blur} />}

          {warnings.length > 0 && (
            <div className="notice-amber pz-warnings" role="status">
              {warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
            </div>
          )}
        </fieldset>

        {/* ---------- accent colour ---------- */}
        <fieldset className="choices pz-group">
          <legend>Accent colour (buttons and links)</legend>
          <div className="pz-swatches">
            {ACCENT_OPTIONS.map((o) => {
              const c = accentContrast(o.value as AccentKey);
              return (
                <label key={o.value} className={`pz-swatch-option ${draft.accent === o.value ? "is-selected" : ""}`}>
                  <input type="radio" name="accent" value={o.value} checked={draft.accent === o.value} onChange={() => set("accent", o.value)} />
                  <span className={`pz-swatch pz-swatch-${o.value}`} aria-hidden="true" />
                  <span className="pz-swatch-text">
                    <span className="pz-swatch-name">{o.label}</span>
                    <span className="muted pz-swatch-ratio">
                      Light {ratio(c.light)} · Dark {ratio(c.dark)}{" "}
                      <span className={c.ok ? "pz-pass" : "pz-contrast-error"}>{c.ok ? "✓ passes AA" : "✗ fails AA"}</span>
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* ---------- words ---------- */}
        <fieldset className="choices pz-group">
          <legend>Words</legend>
          <label>
            School name
            <input
              type="text"
              name="schoolName"
              maxLength={SCHOOL_NAME_MAX}
              value={draft.schoolName}
              onChange={(e) => set("schoolName", e.target.value)}
              required
            />
            <span className="muted pz-help">{draft.schoolName.length} / {SCHOOL_NAME_MAX} characters. Shown in the header, page titles and footer.</span>
          </label>
          <label>
            Login welcome line
            <input
              type="text"
              name="welcomeLine"
              maxLength={WELCOME_MAX}
              value={draft.welcomeLine}
              onChange={(e) => set("welcomeLine", e.target.value)}
            />
            <span className="muted pz-help">{draft.welcomeLine.length} / {WELCOME_MAX} characters. Shown on the login page.</span>
          </label>
        </fieldset>

        {/* ---------- look and motion ---------- */}
        <fieldset className="choices pz-group">
          <legend>Look and motion</legend>
          <div className="pz-pairs">
            <fieldset className="pz-subgroup">
              <legend>Default theme for new visitors</legend>
              {(["light", "dark"] as const).map((v) => (
                <label key={v} className="choice">
                  <input type="radio" name="defaultTheme" value={v} checked={draft.defaultTheme === v} onChange={() => set("defaultTheme", v)} />
                  {v === "light" ? "Light" : "Dark"}
                </label>
              ))}
              <p className="muted pz-help">Each visitor&apos;s own light / dark switch still wins.</p>
            </fieldset>
            <fieldset className="pz-subgroup">
              <legend>Animations</legend>
              {(["max", "normal", "reduced", "off"] as const).map((v) => (
                <label key={v} className="choice">
                  <input type="radio" name="animations" value={v} checked={draft.animations === v} onChange={() => set("animations", v)} />
                  {v === "max" ? "Max (full show)" : v === "normal" ? "Normal" : v === "reduced" ? "Reduced" : "Off"}
                </label>
              ))}
              <p className="muted pz-help">
                Max adds bouncy staggered page entrances, shine on buttons, bigger hover effects, popping chart dots, sliding table rows and slowly
                moving backgrounds. Devices set to reduce motion always get none.
              </p>
            </fieldset>
            <fieldset className="pz-subgroup">
              <legend>Corners</legend>
              {(["rounded", "sharp"] as const).map((v) => (
                <label key={v} className="choice">
                  <input type="radio" name="corners" value={v} checked={draft.corners === v} onChange={() => set("corners", v)} />
                  {v === "rounded" ? "Rounded" : "Sharp"}
                </label>
              ))}
            </fieldset>
            <fieldset className="pz-subgroup">
              <legend>Shadows</legend>
              {(["soft", "none"] as const).map((v) => (
                <label key={v} className="choice">
                  <input type="radio" name="shadows" value={v} checked={draft.shadows === v} onChange={() => set("shadows", v)} />
                  {v === "soft" ? "Soft" : "None"}
                </label>
              ))}
            </fieldset>
          </div>
        </fieldset>

        {/* ---------- logo ---------- */}
        <fieldset className="choices pz-group">
          <legend>Logo</legend>
          <label className="choice">
            <input type="radio" name="logo" value="original" checked={draft.logoImageId === null} onChange={() => set("logoImageId", null)} />
            Use the original DIS logo
          </label>
          <label className="choice">
            <input
              type="radio"
              name="logo"
              value="uploaded"
              checked={draft.logoImageId !== null}
              disabled={uploadedLogoId === null}
              onChange={() => set("logoImageId", uploadedLogoId)}
            />
            My uploaded logo {uploadedLogoId === null && <span className="muted">(upload one below)</span>}
          </label>
          <div className="pz-upload">
            <label className="pz-file">
              <span>Upload a logo (PNG, up to 3 MB; a transparent background looks best)</span>
              <input ref={logoFileRef} type="file" accept="image/png" />
            </label>
            <button type="button" className="btn btn-small" disabled={upload?.busy} onClick={() => sendPicture("logo")}>
              {upload?.busy && upload.kind === "logo" ? "Uploading…" : "Upload logo"}
            </button>
            {uploadMessage("logo")}
          </div>
        </fieldset>

        {/* ---------- student and teacher logos ---------- */}
        <fieldset className="choices pz-group">
          <legend>Student and teacher logos</legend>
          <p className="muted pz-help">
            Everybody without a picture of their own shows this logo, in lists, tables and the header. The Main Admin always shows the school logo.
          </p>
          {(["student", "teacher"] as const).map((role) => {
            const choiceKey = role === "student" ? "studentLogo" : "teacherLogo";
            const idKey = role === "student" ? "studentLogoImageId" : "teacherLogoImageId";
            const choice = draft[choiceKey];
            const imageId = draft[idKey];
            const kind: UploadKind = role === "student" ? "student_logo" : "teacher_logo";
            const fileRef = role === "student" ? studentFileRef : teacherFileRef;
            return (
              <fieldset key={role} className="pz-subgroup pz-role-logo">
                <legend>{ROLE_WORD[role]} logo</legend>
                <div className="pz-icon-row">
                  {ROLE_ICONS.map((o) => (
                    <label key={o.value} className={`pz-icon-option ${choice === o.value ? "is-selected" : ""}`}>
                      <input type="radio" name={choiceKey} value={o.value} checked={choice === o.value} onChange={() => set(choiceKey, o.value)} />
                      <AvatarPreview role={role} icon={o.value} size="lg" name={`${ROLE_WORD[role]} ${o.label}`} />
                      <span className="pz-swatch-name">{o.label}</span>
                    </label>
                  ))}
                  <label className={`pz-icon-option ${choice === "upload" ? "is-selected" : ""}`}>
                    <input
                      type="radio"
                      name={choiceKey}
                      value="upload"
                      checked={choice === "upload"}
                      disabled={imageId === null}
                      onChange={() => set(choiceKey, "upload")}
                    />
                    {imageId !== null ? (
                      <AvatarPreview src={`/api/avatars/role/${role}?v=${imageId}`} size="lg" name={`My own ${role} picture`} />
                    ) : (
                      <span className="pz-icon-empty muted">None yet</span>
                    )}
                    <span className="pz-swatch-name">Upload my own picture</span>
                  </label>
                </div>
                <div className="pz-upload">
                  <label className="pz-file">
                    <span>Upload my own picture (JPG, PNG or WebP, up to 1 MB; it is cropped to a round square)</span>
                    <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" />
                  </label>
                  <button type="button" className="btn btn-small" disabled={upload?.busy} onClick={() => sendPicture(kind)}>
                    {upload?.busy && upload.kind === kind ? "Uploading…" : "Upload picture"}
                  </button>
                  <button type="button" className="btn btn-small btn-ghost" disabled={choice !== "upload"} onClick={() => set(choiceKey, "icon-1")}>
                    Use built-in icon
                  </button>
                  {uploadMessage(kind)}
                </div>
              </fieldset>
            );
          })}
        </fieldset>

        {/* ---------- personal pictures ---------- */}
        <fieldset className="choices pz-group">
          <legend>Personal pictures</legend>
          <label className="choice pz-switch">
            <input type="checkbox" name="personalMaster" value="on" checked={master} onChange={(e) => chooseMaster(e.target.checked)} />
            Let users add their own picture
          </label>
          <label className="choice pz-switch pz-switch-sub">
            <input
              type="checkbox"
              name="personalStudents"
              value="on"
              checked={master && draft.personalPicturesStudents}
              disabled={!master}
              onChange={(e) => set("personalPicturesStudents", e.target.checked)}
            />
            Students may add their own picture
          </label>
          <label className="choice pz-switch pz-switch-sub">
            <input
              type="checkbox"
              name="personalTeachers"
              value="on"
              checked={master && draft.personalPicturesTeachers}
              disabled={!master}
              onChange={(e) => set("personalPicturesTeachers", e.target.checked)}
            />
            Teachers may add their own picture
          </label>
          <p className="muted pz-help">
            Off by default. Who can see a personal picture: the person, teachers and the Main Admin. Other students never see it, and
            visitors who are not logged in never see it. Switching a switch off hides the pictures but keeps them stored.{" "}
            <Link href="/privacy">Read the privacy page</Link>.
          </p>
        </fieldset>

        <div className="pz-actions">
          <button type="submit" className="btn" disabled={saving || resetting}>
            {saving ? "Saving…" : "Save"}
          </button>
          {!confirmReset && (
            <button type="button" className="btn btn-ghost" onClick={() => setConfirmReset(true)} disabled={saving || resetting}>
              Reset to default
            </button>
          )}
        </div>
        {saveState.error && <p className="error" role="alert">{saveState.error}</p>}
        {saveState.done && !resetState.done && <p className="success" role="status">{saveState.done}</p>}
        {saveState.warnings && saveState.warnings.length > 0 && (
          <div className="notice-amber" role="status">
            {saveState.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </div>
        )}
      </form>

      {confirmReset && (
        <form action={resetAction} className="pz-confirm" role="alertdialog" aria-labelledby="pz-confirm-title">
          <p id="pz-confirm-title">
            <b>Reset everything to the original look?</b> Background, colours, school name, welcome line, logo and motion all go back
            to their defaults for everyone. Uploaded pictures are no longer used, the student and teacher logos go back to the
            built-in icon, and personal pictures are switched off. Pictures people already added are kept in storage but hidden
            (switch them on again to show them).
          </p>
          <div className="pz-actions">
            <button type="submit" className="btn" disabled={resetting}>
              {resetting ? "Resetting…" : "Yes, reset everything"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirmReset(false)} disabled={resetting}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {resetState.error && <p className="error" role="alert">{resetState.error}</p>}
      {resetState.done && <p className="success" role="status">{resetState.done}</p>}

      {/* ---------- live preview ---------- */}
      <section className="pz-preview-panel" aria-labelledby="pz-preview-title">
        <div className="pz-preview-head">
          <h2 id="pz-preview-title">Preview</h2>
          <div className="pz-preview-switch" role="group" aria-label="Preview theme">
            {(["light", "dark"] as const).map((t) => (
              <button
                key={t}
                type="button"
                className={`btn btn-small ${previewTheme === t ? "" : "btn-ghost"}`}
                aria-pressed={previewTheme === t}
                onClick={() => setPreviewTheme(t)}
              >
                {t === "light" ? "Light" : "Dark"}
              </button>
            ))}
          </div>
        </div>
        <div
          className="pz-preview"
          data-theme={previewTheme}
          data-pz-bg={shown.background}
          data-pz-corners={shown.corners}
          data-pz-shadows={shown.shadows}
          data-pz-motion={shown.animations}
          aria-label="Preview of the site with these settings"
          role="img"
        >
          <div className="pz-pv-photo" aria-hidden="true" />
          <div className="pz-pv-veil" aria-hidden="true" />
          <div className="pz-pv-content" aria-hidden="true">
            <div className="pz-pv-header">
              <SchoolMark site={shown} width={57} height={38} className="pz-pv-emblem" />
              <span className="pz-pv-name">{shown.schoolName}</span>
            </div>
            <div className="pz-pv-card">
              <p className="pz-pv-title">Welcome</p>
              <p className="pz-pv-text">{shown.welcomeLine}</p>
              <div className="pz-pv-row">
                <span className="pz-pv-button">Start a test</span>
                <span className="pz-pv-link">See my history</span>
              </div>
              <div className="pz-pv-chart">
                <span className="pz-pv-bar pz-pv-bar-1" />
                <span className="pz-pv-bar pz-pv-bar-2" />
                <span className="pz-pv-bar pz-pv-bar-3" />
                <span className="pz-pv-bar pz-pv-bar-4" />
              </div>
              <p className="pz-pv-status">
                <span className="pz-pv-dot" /> Marking in progress
              </p>
              <div className="pz-pv-avatars">
                {(["student", "teacher"] as const).map((role) => {
                  const choice = role === "student" ? shown.studentLogo : shown.teacherLogo;
                  const imageId = role === "student" ? shown.studentLogoImageId : shown.teacherLogoImageId;
                  const src = choice === "upload" && imageId !== null ? `/api/avatars/role/${role}?v=${imageId}` : null;
                  const icon = (choice === "upload" ? "icon-1" : choice) as AvatarIconKey;
                  return (
                    <span key={role} className="pz-pv-avatar-group">
                      {(["sm", "md", "lg"] as const).map((size) => (
                        <AvatarPreview key={size} src={src} icon={icon} role={role} size={size} name="" />
                      ))}
                      <span className="pz-pv-avatar-label">{ROLE_WORD[role]}</span>
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
        <p className="muted pz-help">The preview is only shown here. Nothing changes for others until you press Save (uploaded pictures are used straight away).</p>
      </section>
    </div>
  );
}
