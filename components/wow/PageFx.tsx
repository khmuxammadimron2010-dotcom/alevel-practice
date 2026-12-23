"use client";
// Moving between pages: sparks fly from the link that was clicked (ones and zeros on a Computer Science card) and the new
// page opens in a growing circle from that same point. Decoration only: the link works at its normal speed, nothing waits
// for this, and clicks go straight through. In the layout once, so it covers every page.
// The test-taking page (/test/12) is left calm; its results page is not.
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef } from "react";
import { wowAllowed } from "./motion";

const calm = (path: string) => /^\/test\/\d+\/?$/.test(path);
const isEntry = (path: string) => path === "/login" || path === "/register";

export function PageFx() {
  const path = usePathname();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const click = useRef<{ x: number; y: number; at: number } | null>(null);
  const previous = useRef(path);

  useEffect(() => {
    let frame = 0;
    const burst = (x: number, y: number, asBits: boolean) => {
      const canvas = canvasRef.current;
      const pen = canvas?.getContext("2d");
      if (!canvas || !pen) return;
      cancelAnimationFrame(frame);
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      const [w, h] = [canvas.clientWidth, canvas.clientHeight];
      canvas.width = w * scale;
      canvas.height = h * scale;
      pen.scale(scale, scale);
      const style = getComputedStyle(canvas);
      const colours = [style.color, style.getPropertyValue("--cloud-accent").trim() || style.color];
      const sparks = Array.from({ length: 54 }, (_, i) => {
        const angle = Math.random() * Math.PI * 2;
        const speed = 120 + Math.random() * 620;
        return { vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, size: 2 + Math.random() * 3.5, colour: colours[i % 3 === 0 ? 1 : 0], text: Math.random() < 0.5 ? "0" : "1" };
      });
      pen.font = "800 17px ui-monospace, Consolas, monospace";
      const start = performance.now();
      const draw = (now: number) => {
        const t = Math.max(0, (now - start) / 750);
        pen.clearRect(0, 0, w, h);
        if (t >= 1) return;
        const out = (1 - (1 - t) ** 3) * 0.42; // fast, then slowing down
        for (const s of sparks) {
          pen.globalAlpha = (1 - t) ** 1.4;
          pen.fillStyle = s.colour;
          const [sx, sy] = [x + s.vx * out, y + s.vy * out + 60 * t * t];
          if (asBits) pen.fillText(s.text, sx, sy);
          else pen.fillRect(sx, sy, s.size, s.size);
        }
        frame = requestAnimationFrame(draw);
      };
      frame = requestAnimationFrame(draw);
    };

    const onClick = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (link.target === "_blank" || link.hasAttribute("download") || link.origin !== location.origin) return;
      if (link.pathname === location.pathname || calm(link.pathname) || !wowAllowed()) return;
      // Enter on the keyboard is a click without a place: use the middle of the link
      const box = link.getBoundingClientRect();
      const [x, y] = e.clientX || e.clientY ? [e.clientX, e.clientY] : [box.left + box.width / 2, box.top + box.height / 2];
      click.current = { x, y, at: performance.now() };
      burst(x, y, link.querySelector("[data-bits]") !== null);
    };
    document.addEventListener("click", onClick, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("click", onClick, true);
    };
  }, []);

  // The new page is in place but not painted yet: open it from the point of the click (or the middle, after "Back").
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = path;
    const main = document.getElementById("main");
    if (from === path || !main || calm(path) || !wowAllowed()) return;
    if (isEntry(from) && !isEntry(path)) return; // after logging in the Welcome flight does this job
    const recent = click.current && performance.now() - click.current.at < 8000 ? click.current : null;
    click.current = null;
    const box = main.getBoundingClientRect();
    main.style.setProperty("--enter-x", `${Math.round((recent?.x ?? window.innerWidth / 2) - box.left)}px`);
    main.style.setProperty("--enter-y", `${Math.round((recent?.y ?? window.innerHeight / 2) - box.top)}px`);
    main.classList.remove("wow-enter");
    void main.offsetWidth; // so the same animation can start again
    main.classList.add("wow-enter");
    const timer = setTimeout(() => main.classList.remove("wow-enter"), 800);
    return () => {
      clearTimeout(timer);
      main.classList.remove("wow-enter");
    };
  }, [path]);

  return <canvas ref={canvasRef} className="wow-page-fx" aria-hidden="true" />;
}
