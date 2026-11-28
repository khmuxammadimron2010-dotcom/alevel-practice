// A small coloured icon tile for a subject (student pages). Pure presentation: no data, no client code.
// The tint and the icon are picked from fixed sets by a hash of the subject NAME, so the same subject always
// looks the same (no randomness). Colours come only from CSS classes (stu-tint-0 .. 5), never from here.

/** Same name -> same number, always. */
export function subjectHash(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 9973;
  return h;
}

const ICONS = [
  // open book
  <path key="book" d="M4 5.5A2.5 2.5 0 0 1 6.5 3H12v16H6.5A2.5 2.5 0 0 0 4 21.5v-16zM20 5.5A2.5 2.5 0 0 0 17.5 3H12v16h5.5a2.5 2.5 0 0 1 2.5 2.5v-16z" />,
  // flask
  <path key="flask" d="M9 3h6M10 3v6.2L5.2 18a2 2 0 0 0 1.7 3h10.2a2 2 0 0 0 1.7-3L14 9.2V3" />,
  // atom-like orbit
  <g key="atom"><circle cx="12" cy="12" r="1.8" /><ellipse cx="12" cy="12" rx="9" ry="3.6" /><ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(60 12 12)" /><ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(120 12 12)" /></g>,
  // line chart
  <path key="chart" d="M4 19V5M4 19h16M8 15l3.5-4 3 2.5L19 7" />,
  // pencil
  <path key="pencil" d="M4 20l1-4L16.5 4.5a2 2 0 0 1 3 3L8 19l-4 1zM14 7l3 3" />,
  // lightbulb
  <path key="bulb" d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z" />,
];

export function SubjectTile({ name, large = false }: { name: string; large?: boolean }) {
  const h = subjectHash(name);
  return (
    <span className={`stu-tile stu-tint-${h % 6}${large ? " stu-tile-large" : ""}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" className="stu-tile-icon" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {ICONS[(h >> 3) % ICONS.length]}
      </svg>
    </span>
  );
}
