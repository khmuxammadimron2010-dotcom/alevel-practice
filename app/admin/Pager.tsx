import Link from "next/link";

// "← Previous | Page 2 of 5 | Next →" for admin lists. `href(page)` builds the link
// for a page number (so each list can keep its own filters in the address).
export function Pager({ page, pages, href }: { page: number; pages: number; href: (page: number) => string }) {
  if (pages <= 1) return null;
  return (
    <p className="pager">
      {page > 1 ? <Link href={href(page - 1)}>← Previous</Link> : <span />}
      <span className="muted">Page {page} of {pages}</span>
      {page < pages ? <Link href={href(page + 1)}>Next →</Link> : <span />}
    </p>
  );
}
