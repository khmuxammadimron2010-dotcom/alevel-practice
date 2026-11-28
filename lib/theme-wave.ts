// Geometry for the circular "wave" that spreads the new theme across the page (see components/ThemeToggle.tsx).
// Pure maths, no browser needed, so a test can check it.

/**
 * How big the circle must be, centred on (x, y), to just cover a width x height screen:
 * the distance from the centre to the FARTHEST corner. With the icon at the top right that is the bottom-left corner,
 * so the wave finishes exactly there.
 */
export function farthestCornerRadius(x: number, y: number, width: number, height: number): number {
  return Math.hypot(Math.max(x, width - x), Math.max(y, height - y));
}
