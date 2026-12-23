"use client";
// Right after logging in: a deep blue curtain with the person's first name in large type, which then slides up and shows
// the page. Under two seconds, once per log-in; any key, click or touch skips it. The page underneath is already loaded,
// so nobody waits for the site, and a screen reader never notices it. All the movement is CSS (.wow-welcome in globals.css).
import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { wowAllowed } from "./motion";
import { takeArrival } from "./welcome-flag";

const TOTAL_MS = 1900; // a little after the curtain is up (see curtain-up in globals.css)

export function Welcome({ name }: { name: string }) {
  const [kind, setKind] = useState<"back" | "new" | null>(null);

  // Before the page is painted, so the page does not flash first.
  useLayoutEffect(() => {
    const arrived = takeArrival();
    if (arrived && wowAllowed()) setKind(arrived);
  }, []);

  useEffect(() => {
    if (!kind) return;
    const close = () => setKind(null);
    const end = setTimeout(close, TOTAL_MS);
    window.addEventListener("keydown", close);
    return () => {
      clearTimeout(end);
      window.removeEventListener("keydown", close);
    };
  }, [kind]);

  if (!kind) return null;
  // Straight into <body>: inside the page, the page's own entrance animation would drag it along.
  return createPortal(
    <div className="wow-welcome" aria-hidden="true" onPointerDown={() => setKind(null)}>
      <div className="wow-welcome-text">
        <p className="wow-welcome-line">{kind === "back" ? "Welcome back" : "Welcome"}</p>
        {/* the outer box hides the name until it rises into it */}
        <p className="wow-welcome-name"><span>{name}</span></p>
        <span className="wow-welcome-rule" />
      </div>
    </div>,
    document.body,
  );
}
