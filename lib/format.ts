// Tiny display helpers for the teacher pages. Pure functions: no database, no scheme.

/** "2026-11-28" (UTC). */
export function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** "2026-11-28 14:05 UTC". */
export function formatDateTime(d: Date): string {
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
}

/** How long ago something was: "less than a minute", "5 min", "2 h 10 min", "3 days". */
export function formatAge(from: Date, nowMs: number = Date.now()): string {
  const minutes = Math.max(0, Math.floor((nowMs - from.getTime()) / 60_000));
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} days`;
}
