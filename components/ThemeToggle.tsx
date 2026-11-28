"use client";
// The light / dark switch: a real <button> (works with the keyboard, has a visible focus ring, tap area at least 40px,
// see .theme-toggle in app/globals.css) with an inline-SVG sun / moon (no icon library).
//
// How the theme is kept:
//  - The visitor's choice is saved in localStorage under "dis-theme" ("dark" or "light"). Every read and write is
//    wrapped in try/catch, so the site still works (it just forgets the choice) if the browser blocks storage.
//  - A tiny script in <head> (app/layout.tsx) puts data-theme="dark" on <html> BEFORE the page paints, so there is no
//    flash of the wrong colours. This button only changes that same attribute and saves the choice.
//  - The icons are both in the button; CSS fades and turns one into the other from the attribute (so the right one
//    shows even before this component runs).
//
// The animation (the new theme spreads from the icon as a circle until it covers the screen, ending in the corner
// farthest from the icon):
//  - It uses the browser's View Transitions API: the browser takes a picture of the old page, we change the attribute,
//    and the picture of the new page is revealed through a growing circle (the @keyframes theme-wave in
//    app/globals.css; the animation itself is CSS, this file only tells it where the circle starts and how big it ends).
//  - A browser without that API, or a visitor who asked for reduced motion, gets the plain instant switch.
import { useEffect, useState } from "react";
import { farthestCornerRadius } from "@/lib/theme-wave";

const KEY = "dis-theme";

// The one part of the View Transitions API we use (older TypeScript DOM typings may not know it).
type DocumentWithTransitions = Document & {
  startViewTransition?: (update: () => void) => { finished: Promise<unknown> };
};

export function ThemeToggle() {
  const [dark, setDark] = useState(false);

  // The head script has already set the theme; just read it so the label says the right thing.
  useEffect(() => {
    setDark(document.documentElement.getAttribute("data-theme") === "dark");
  }, []);

  function toggle(event: React.MouseEvent<HTMLButtonElement>) {
    const root = document.documentElement;
    // Read the real current theme (not the state) so pressing quickly twice never gets out of step.
    const next = root.getAttribute("data-theme") !== "dark";

    // The instant switch (also what the animation runs inside).
    function apply() {
      setDark(next);
      if (next) root.setAttribute("data-theme", "dark");
      else root.removeAttribute("data-theme");
      try {
        localStorage.setItem(KEY, next ? "dark" : "light");
      } catch {
        // storage is blocked: the choice simply is not remembered for next time
      }
    }

    const doc = document as DocumentWithTransitions;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (typeof doc.startViewTransition !== "function" || reduceMotion) {
      apply(); // no animation: switch at once
      return;
    }

    // The circle starts at the centre of the sun / moon button and grows until it reaches the farthest screen corner.
    const box = event.currentTarget.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const radius = farthestCornerRadius(x, y, root.clientWidth, window.innerHeight);
    root.style.setProperty("--wave-x", `${x}px`);
    root.style.setProperty("--wave-y", `${y}px`);
    root.style.setProperty("--wave-r", `${Math.ceil(radius)}px`);

    const cleanUp = () => {
      root.style.removeProperty("--wave-x");
      root.style.removeProperty("--wave-y");
      root.style.removeProperty("--wave-r");
      if (!root.getAttribute("style")) root.removeAttribute("style"); // do not leave an empty style="" behind
    };
    try {
      doc.startViewTransition(apply).finished.then(cleanUp, cleanUp);
    } catch {
      // the browser refused to start it: make sure the switch still happens
      cleanUp();
      apply();
    }
  }

  // The label says what pressing the button WILL do.
  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  return (
    <button type="button" className="theme-toggle" onClick={toggle} aria-label={label} title={label}>
      {/* moon (shown in light mode) */}
      <svg className="theme-icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
      </svg>
      {/* sun (shown in dark mode) */}
      <svg className="theme-icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
      </svg>
    </button>
  );
}
