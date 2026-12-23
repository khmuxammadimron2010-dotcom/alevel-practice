import { teachersMarkEverything } from "@/lib/teacher-checking";
import { ShapeStage } from "@/components/wow/ShapeStage";
import { SHOWCASE } from "@/lib/wow/shapes";

// Decoration for the public pages (log in, register, waiting for approval, change password).
// Styling only: small inline SVG pictures. They hold no colours of their own: every shape has a CSS class
// (pub-ill-*, pub-icon-*) or uses currentColor, and the colours come from the theme variables in app/globals.css,
// so they follow the light and the dark theme. No images to download. (The moving cloud is components/wow.)

/** The friendly study picture on the violet side of the log-in and register pages: a stack of books, a graduation cap, a pencil. */
export function StudyIllustration() {
  return (
    <svg className="pub-illustration" viewBox="0 0 320 220" role="img" aria-label="A stack of books with a graduation cap and a pencil" focusable="false">
      {/* soft floating shapes */}
      <circle className="pub-ill-soft pub-float-a" cx="34" cy="56" r="11" />
      <circle className="pub-ill-ring pub-float-b" cx="292" cy="34" r="9" />
      <path className="pub-ill-plus pub-float-c" d="M52 128v14M45 135h14" />
      <path className="pub-ill-plus pub-float-a" d="M270 150v12M264 156h12" />
      {/* a "marked" badge */}
      <g className="pub-float-b">
        <circle className="pub-ill-badge" cx="248" cy="62" r="17" />
        <path className="pub-ill-tick" d="M240 62l6 6 11-12" />
      </g>
      {/* the books */}
      <rect className="pub-ill-book-1" x="52" y="172" width="196" height="28" rx="6" />
      <rect className="pub-ill-pages" x="232" y="176" width="14" height="20" rx="3" />
      <path className="pub-ill-spine" d="M74 172v28M84 172v28" />
      <rect className="pub-ill-book-2" x="72" y="144" width="164" height="28" rx="6" />
      <rect className="pub-ill-pages" x="222" y="148" width="12" height="20" rx="3" />
      <path className="pub-ill-spine" d="M92 144v28" />
      <rect className="pub-ill-book-3" x="62" y="118" width="148" height="26" rx="6" />
      <rect className="pub-ill-pages" x="196" y="122" width="12" height="18" rx="3" />
      <path className="pub-ill-spine" d="M82 118v26M92 118v26" />
      {/* the graduation cap on top */}
      <path className="pub-ill-cap" d="M118 92v16c0 9 38 9 38 9s38 0 38-9V92l-38 14z" />
      <polygon className="pub-ill-cap" points="156,56 236,86 156,116 76,86" />
      <path className="pub-ill-tassel" d="M156 86l70 3v22" />
      <rect className="pub-ill-tassel-end" x="222" y="108" width="8" height="16" rx="3" />
      {/* the pencil */}
      <g transform="translate(284 98) rotate(24)">
        <rect className="pub-ill-pencil" x="-8" y="0" width="16" height="78" rx="3" />
        <rect className="pub-ill-pencil-band" x="-8" y="10" width="16" height="9" />
        <rect className="pub-ill-eraser" x="-8" y="-12" width="16" height="12" rx="4" />
        <polygon className="pub-ill-tip" points="-8,78 8,78 0,98" />
        <polygon className="pub-ill-lead" points="-3,90 3,90 0,98" />
      </g>
    </svg>
  );
}

// The three benefit icons (24 x 24, outline style, drawn with currentColor).
function Icon({ children }: { children: React.ReactNode }) {
  return (
    <svg className="pub-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

type Point = { icon: "bolt" | "spark" | "chart"; title: string; text: string };

const PROGRESS_POINT: Point = { icon: "chart", title: "See your progress", text: "A chart of every test shows where you are improving." };

// The first two benefits say who marks, so they depend on how the site is set up.
const TEACHER_POINTS: Point[] = [
  { icon: "bolt", title: "Checked by your teachers", text: "Hand in a test and a teacher reads and marks every answer." },
  { icon: "spark", title: "Feedback after the test", text: "You see your score and comments once the whole test has been checked." },
  PROGRESS_POINT,
];
const AUTO_POINTS: Point[] = [
  { icon: "bolt", title: "Instant marks", text: "Multiple-choice and short answers are marked the moment you finish." },
  { icon: "spark", title: "AI feedback after the test", text: "Long answers are marked against the mark scheme, with short feedback." },
  PROGRESS_POINT,
];

function PointIcon({ name }: { name: Point["icon"] }) {
  if (name === "bolt") {
    return (
      <Icon>
        <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
      </Icon>
    );
  }
  if (name === "spark") {
    return (
      <Icon>
        <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
        <path d="M19 16v4M17 18h4" />
      </Icon>
    );
  }
  return (
    <Icon>
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </Icon>
  );
}

/** The violet side panel: a short welcome, the picture and three benefits. */
export function PublicHero({ eyebrow, title, text }: { eyebrow: string; title: string; text: string }) {
  return (
    <aside className="pub-hero" aria-label="Why use this site">
      <span className="pub-orb pub-orb-1" aria-hidden="true" />
      <span className="pub-orb pub-orb-2" aria-hidden="true" />
      <p className="pub-eyebrow">{eyebrow}</p>
      <p className="pub-hero-title">{title}</p>
      <p className="pub-hero-text">{text}</p>
      {/* The particle cloud; the drawn picture is what people see when animation is off. */}
      <ShapeStage shapes={SHOWCASE} captions spells zoom={0.66} className="wow-stage wow-stage-hero">
        <StudyIllustration />
      </ShapeStage>
      <ul className="pub-points">
        {(teachersMarkEverything() ? TEACHER_POINTS : AUTO_POINTS).map((p) => (
          <li key={p.icon}>
            <span className="pub-point-icon">
              <PointIcon name={p.icon} />
            </span>
            <span>
              <strong>{p.title}</strong>
              <span className="pub-point-text">{p.text}</span>
            </span>
          </li>
        ))}
      </ul>
    </aside>
  );
}

/** A round picture at the top of the single-card pages (waiting, change password). */
export function StatusIcon({ kind }: { kind: "hourglass" | "stop" | "pause" | "lock" }) {
  return (
    <div className={`pub-status pub-status-${kind}`} aria-hidden="true">
      <svg viewBox="0 0 64 64" focusable="false">
        {kind === "hourglass" && (
          <>
            <path className="pub-hg-frame" d="M18 8h28M18 56h28" />
            <path className="pub-hg-glass" d="M21 8c0 14 8 17 11 24-3 7-11 10-11 24M43 8c0 14-8 17-11 24 3 7 11 10 11 24" />
            <path className="pub-hg-sand-top" d="M25 14h14c-1 6-5 9-7 12-2-3-6-6-7-12z" />
            <path className="pub-hg-stream" d="M32 30v14" />
            <path className="pub-hg-sand-bottom" d="M25 54c1-6 4-9 7-9s6 3 7 9z" />
          </>
        )}
        {kind === "stop" && (
          <>
            <circle className="pub-hg-glass" cx="32" cy="32" r="21" />
            <path className="pub-hg-glass" d="M22 22l20 20M42 22 22 42" />
          </>
        )}
        {kind === "pause" && (
          <>
            <circle className="pub-hg-glass" cx="32" cy="32" r="21" />
            <path className="pub-hg-glass" d="M26 23v18M38 23v18" />
          </>
        )}
        {kind === "lock" && (
          <>
            <rect className="pub-hg-glass" x="16" y="28" width="32" height="24" rx="6" />
            <path className="pub-hg-glass" d="M22 28v-6a10 10 0 0 1 20 0v6" />
            <circle className="pub-hg-sand-bottom" cx="32" cy="39" r="3" />
            <path className="pub-hg-glass" d="M32 42v4" />
          </>
        )}
      </svg>
    </div>
  );
}
