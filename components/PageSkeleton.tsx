// The grey placeholder shown INSTANTLY while a page waits for the database (used by every loading.tsx).
// Server component, no JavaScript. Without it the browser stays on the old page until the new one is
// completely ready, which feels like "the site is slow" even when the data arrives quickly. With it,
// Next.js can also prefetch the page's frame, so clicking a link changes the screen immediately.
// Styling: .page-skeleton / .skeleton-* in app/globals.css (colours come from theme variables).
export function PageSkeleton({ cards = 2 }: { cards?: number }) {
  return (
    <div className="page-skeleton" role="status" aria-busy="true" aria-live="polite">
      <span className="skeleton-bar skeleton-title" />
      {Array.from({ length: cards }, (_, i) => (
        <div className="card section" key={i}>
          <span className="skeleton-bar skeleton-bar-short" />
          <span className="skeleton-bar skeleton-bar-wide" />
          <span className="skeleton-bar skeleton-bar-medium" />
        </div>
      ))}
      <p className="muted">Loading…</p>
    </div>
  );
}
