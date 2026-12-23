"use client";
// Moving between pages: the new page is wiped in from left to right, like turning a page (.wow-enter in globals.css).
// Decoration only: links work at their normal speed and nothing waits for this. In the layout once, so it covers every
// page. The test-taking page (/test/12) is left calm; its results page is not.
// (The first version threw sparks and opened a circle from the click: the owner did not want anything spreading out.)
import { usePathname } from "next/navigation";
import { useLayoutEffect, useRef } from "react";
import { wowAllowed } from "./motion";

const calm = (path: string) => /^\/test\/\d+\/?$/.test(path);
const isEntry = (path: string) => path === "/login" || path === "/register";

export function PageFx() {
  const path = usePathname();
  const previous = useRef(path);

  // The new page is in place but not painted yet.
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = path;
    const main = document.getElementById("main");
    if (from === path || !main || calm(path) || !wowAllowed()) return;
    if (isEntry(from) && !isEntry(path)) return; // after logging in the Welcome curtain does this job
    main.classList.remove("wow-enter");
    void main.offsetWidth; // so the same animation can start again
    main.classList.add("wow-enter");
    const timer = setTimeout(() => main.classList.remove("wow-enter"), 700);
    return () => {
      clearTimeout(timer);
      main.classList.remove("wow-enter");
    };
  }, [path]);

  return null;
}
