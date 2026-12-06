// Small inline SVG icons for the two admin dashboards (no icon library, no images, no client JavaScript).
// They draw with `currentColor`, so the colour comes from the stylesheet (class .adm-icon) and follows the light / dark theme.
// They are decoration only: aria-hidden, the number and the words next to them say everything.

const PATHS = {
  students: ["M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6", "M16.5 11a2.5 2.5 0 1 0 0-5", "M17 14.2c2.5.4 4 2.4 4 5.3"],
  teachers: ["M2 9l10-5 10 5-10 5z", "M6 11.5V16c0 1.5 3 3 6 3s6-1.5 6-3v-4.5", "M22 9v6"],
  teacherWaiting: ["M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z", "M2.5 20c0-3.5 2.7-6 6.5-6s6.5 2.5 6.5 6", "M19 8v6", "M16 11h6"],
  classes: ["M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z", "M8 21h8", "M12 17v4"],
  subjects: ["M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z", "M4 19.5V21h16"],
  questions: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M9.6 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.2 1-1.2 1.8", "M12 17h.01"],
  queue: ["M4 6h16", "M4 12h16", "M4 18h10"],
  marking: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"],
  clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 7v5l3 2"],
  review: ["M5 21V4", "M5 4h12l-2 4 2 4H5"],
  tokens: ["M13 2L4 14h7l-1 8 9-12h-7z"],
  requests: ["M4 8h14", "M15 5l3 3-3 3", "M20 16H6", "M9 13l-3 3 3 3"],
  cap: ["M4 17a8 8 0 1 1 16 0", "M12 17l4-5"],
  worker: ["M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5h0a1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"],
  arrow: ["M5 12h14", "M13 6l6 6-6 6"],
  palette: ["M12 21a9 9 0 1 1 9-9c0 2.2-1.8 3.5-3.8 3.5h-1.7a1.8 1.8 0 0 0-1.3 3.1 1.5 1.5 0 0 1-1.2 2.4z", "M7.5 11h.01", "M10 7.5h.01", "M14.5 7.5h.01"],
} as const;

export type AdmIconName = keyof typeof PATHS;

export function AdmIcon({ name }: { name: AdmIconName }) {
  return (
    <svg className="adm-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
