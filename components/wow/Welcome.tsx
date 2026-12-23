"use client";
// Right after logging in: a flight through the stars, the stars land as the person's own first name, the name bursts and
// the page is there. About three seconds, once per log-in; any key, click or touch skips it. It covers the page but the
// page underneath is already loaded, so nobody waits for the site, and a screen reader never notices it.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { wowAllowed } from "./motion";
import { takeArrival } from "./welcome-flag";
import { wordDots } from "./word";

const LAND = 0.8; // seconds: the stars start to form the name
const BURST = 2.3; // the name flies apart ...
const FADE = 2.5; // ... and the page appears behind it
const END = 3.1;

export function Welcome({ name }: { name: string }) {
  const [kind, setKind] = useState<"back" | "new" | null>(null);
  const [leaving, setLeaving] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Before the page is painted, so the page does not flash first.
  useLayoutEffect(() => {
    const arrived = takeArrival();
    if (arrived && wowAllowed()) setKind(arrived);
  }, []);

  useEffect(() => {
    if (!kind) return;
    const close = () => setKind(null);
    // Timers, not frames, end it: even a browser that draws nothing gets its page back.
    const fade = setTimeout(() => setLeaving(true), FADE * 1000);
    const end = setTimeout(close, END * 1000);
    window.addEventListener("keydown", close);

    const canvas = canvasRef.current;
    const pen = canvas?.getContext("2d");
    let frame = 0;
    if (canvas && pen) {
      const [w, h] = [canvas.clientWidth, canvas.clientHeight]; // its real size
      const scale = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = w * scale;
      canvas.height = h * scale;
      pen.scale(scale, scale);
      const style = getComputedStyle(canvas);
      const colours = [style.color, style.getPropertyValue("--cloud-accent").trim() || style.color];
      const count = w < 760 ? 1300 : 2600;
      const word = wordDots(name, count);
      const half = word ? Math.min(w * 0.42, 460, (h * 0.3) / word.ratio) : 0; // half the width of the name on the screen
      const far = Math.hypot(w, h);

      // Every star: where it is in the tunnel (x, y, depth), then where it is on the screen.
      const stars = Array.from({ length: count }, (_, i) => {
        const angle = Math.random() * Math.PI * 2;
        const r = 0.05 + Math.random() * 0.6;
        return { a: Math.cos(angle) * r, b: Math.sin(angle) * r, z: 0.1 + Math.random(), x: 0, y: 0, vx: 0, vy: 0, pull: 70 + Math.random() * 90, hot: word?.accent[i] ? 1 : 0 };
      });

      const start = performance.now();
      let last = start;
      let first = true;
      let burst = false;
      const draw = (now: number) => {
        const dt = Math.min((now - last) / 1000, 0.04);
        last = now;
        const clock = (now - start) / 1000; // the real time, so a slow computer does not fall behind the timers above
        pen.clearRect(0, 0, w, h);
        const lines = [new Path2D(), new Path2D()];
        if (clock > BURST && !burst) {
          burst = true;
          for (const s of stars) {
            const [dx, dy] = [s.x - w / 2, s.y - h / 2];
            const d = Math.hypot(dx, dy) || 1;
            const power = 500 + Math.random() * 1500;
            s.vx = (dx / d) * power + (Math.random() - 0.5) * 500;
            s.vy = (dy / d) * power + (Math.random() - 0.5) * 900;
          }
        }
        for (let i = 0; i < count; i++) {
          const s = stars[i];
          const [ox, oy] = [s.x, s.y];
          if (clock < LAND || !word) {
            s.z -= dt * (0.25 + clock * 1.5); // faster and faster
            let fresh = first;
            if (s.z < 0.06) {
              s.z += 1;
              fresh = true;
            }
            s.x = w / 2 + (s.a / s.z) * far * 0.5;
            s.y = h / 2 + (s.b / s.z) * far * 0.5;
            s.vx = 0;
            s.vy = 0;
            if (fresh) continue; // no line across the screen for a star that starts again
          } else if (!burst) {
            // bring in the ones that flew far off the screen, so all arrive together
            s.x = Math.max(-0.4 * w, Math.min(1.4 * w, s.x));
            s.y = Math.max(-0.4 * h, Math.min(1.4 * h, s.y));
            const drag = Math.exp(-15 * dt);
            s.vx = (s.vx + (w / 2 + word.x[i] * half - s.x) * s.pull * dt) * drag;
            s.vy = (s.vy + (h / 2 - word.y[i] * half - s.y) * s.pull * dt) * drag;
            s.x += s.vx * dt;
            s.y += s.vy * dt;
          } else {
            s.x += s.vx * dt;
            s.y += s.vy * dt;
          }
          // a streak while it flies, a dot while it stands
          lines[s.hot].moveTo(ox, oy);
          lines[s.hot].lineTo(s.x + 0.1, s.y);
        }
        first = false;
        pen.lineCap = "round";
        pen.lineWidth = w < 760 ? 1.8 : 2.6;
        lines.forEach((line, k) => {
          pen.strokeStyle = colours[k];
          pen.stroke(line);
        });
        frame = requestAnimationFrame(draw);
      };
      frame = requestAnimationFrame(draw);
    }
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(fade);
      clearTimeout(end);
      window.removeEventListener("keydown", close);
    };
  }, [kind, name]);

  if (!kind) return null;
  // Straight into <body>: inside the page, the page's own entrance animation would drag it along.
  return createPortal(
    <div className={leaving ? "wow-welcome is-leaving" : "wow-welcome"} aria-hidden="true" onPointerDown={() => setKind(null)}>
      <canvas ref={canvasRef} className="wow-welcome-stars" />
      <p className="wow-welcome-line">{kind === "back" ? "Welcome back" : "Welcome"}</p>
    </div>,
    document.body,
  );
}
