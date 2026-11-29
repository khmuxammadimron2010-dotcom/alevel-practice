"use client";

import { useEffect, useRef } from "react";
import {
  applyPointer,
  createFlakes,
  createPile,
  flakeCountFor,
  landOnPile,
  pileHeightAt,
  resizePile,
  settlePile,
  shouldLand,
  stepFlakes,
  type Flake,
  type Pile,
} from "@/lib/snow-physics";

// A small canvas snow field. The flakes fall slowly and are pushed by the mouse like wind.
// This is the one deliberate place that uses requestAnimationFrame (see CLAUDE.md, Design / Motion).
// The canvas never gets clicks or focus (CSS: pointer-events none). The maths lives in lib/snow-physics.ts.

const WIND_RADIUS = 140; // px around the pointer that feel the wind
const NARROW_MAX = 640; // same phone breakpoint as the CSS
const PILE_MAX_HEIGHT = 16; // px: the drift never grows taller than this (tune here)
const BASELINE_EVERY = 250; // ms between looks at where the footer is

export function SnowField() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const root = document.documentElement;
    root.dataset.snow = "canvas"; // lets the CSS hide the old pure-CSS snow layers

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const touchOnly = window.matchMedia("(hover: none)").matches;

    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    let colour = "currentcolor"; // replaced by the --flake variable as soon as it is read
    let pileFill = "currentcolor"; // --snow
    let pileEdge = "currentcolor"; // --snow-soft
    let pile: Pile = createPile(window.innerWidth);
    let baseline = window.innerHeight; // where the drift sits (viewport px): footer top or screen bottom
    let baselineTarget = baseline;
    let lastBaselineCheck = 0;
    let rafId = 0;
    let lastTime = 0;
    let running = false;

    // Pointer state (smoothed velocity in px per second).
    let px = 0;
    let py = 0;
    let pvx = 0;
    let pvy = 0;
    let lastMove = 0;
    let havePointer = false;

    const readColour = () => {
      const value = getComputedStyle(root).getPropertyValue("--flake").trim();
      if (value) colour = value;
      const styles = getComputedStyle(root);
      pileFill = styles.getPropertyValue("--snow").trim() || pileFill;
      pileEdge = styles.getPropertyValue("--snow-soft").trim() || pileEdge;
    };

    // Find the footer's top edge (when the footer is on screen), else the bottom of the screen.
    const readBaseline = () => {
      const footer = document.querySelector("footer");
      const top = footer ? footer.getBoundingClientRect().top : window.innerHeight;
      baselineTarget = top < window.innerHeight ? top : window.innerHeight;
      lastBaselineCheck = performance.now();
    };
    const onScroll = () => readBaseline();

    // Size the canvas to the window (pixel ratio capped at 2) and make flakes when the size changed a lot.
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const newW = window.innerWidth;
      const newH = window.innerHeight;
      canvas.width = Math.round(newW * dpr);
      canvas.height = Math.round(newH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = flakeCountFor(newW, newH, newW <= NARROW_MAX);
      const changedALot = Math.abs(newW - width) > width * 0.25 || Math.abs(newH - height) > height * 0.25;
      width = newW;
      height = newH;
      pile = resizePile(pile, newW);
      readBaseline();
      if (!running) baseline = baselineTarget;
      if (flakes.length === 0 || changedALot) flakes = createFlakes(count, width, height, Math.random);
      if (!running) draw(); // keep a still picture correct (reduced motion / paused tab)
    };

    // Six arms, each with two small side branches, drawn with straight lines.
    const draw = () => {
      ctx.clearRect(0, 0, width, height);
      ctx.strokeStyle = colour;
      ctx.lineCap = "round";
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        const r = f.size / 2;
        const branch = r * 0.4;
        ctx.globalAlpha = 0.35 + (f.size / 16) * 0.55; // bigger = nearer = clearer
        ctx.lineWidth = Math.max(0.8, f.size / 9);
        ctx.beginPath();
        for (let a = 0; a < 6; a++) {
          const ang = f.rot + (a * Math.PI) / 3;
          const cos = Math.cos(ang);
          const sin = Math.sin(ang);
          ctx.moveTo(f.x, f.y);
          ctx.lineTo(f.x + cos * r, f.y + sin * r);
          // two branches, half way along the arm, 60 degrees either side
          const bx = f.x + cos * r * 0.6;
          const by = f.y + sin * r * 0.6;
          const left = ang + Math.PI / 3;
          const right = ang - Math.PI / 3;
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + Math.cos(left) * branch, by + Math.sin(left) * branch);
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + Math.cos(right) * branch, by + Math.sin(right) * branch);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (running) drawPile(); // a still (reduced motion / paused) picture has no pile
    };

    // The drift: one smooth filled path through the column tops, plus a soft line along its top.
    const drawPile = () => {
      const h = pile.heights;
      const n = h.length;
      if (n < 2) return;
      const cell = pile.cell;
      ctx.beginPath();
      ctx.moveTo(0, baseline - h[0]);
      for (let i = 0; i < n - 1; i++) {
        // control point = this column top; the curve ends half way to the next column top
        const cx = (i + 0.5) * cell;
        const cy = baseline - h[i];
        const nx = (i + 1.5) * cell;
        const ny = baseline - h[i + 1];
        ctx.quadraticCurveTo(cx, cy, (cx + nx) / 2, (cy + ny) / 2);
      }
      ctx.lineTo(width, baseline - h[n - 1]);
      ctx.strokeStyle = pileEdge;
      ctx.lineWidth = 1.5;
      ctx.stroke(); // soft edge along the top only
      ctx.lineTo(width, baseline + 2);
      ctx.lineTo(0, baseline + 2);
      ctx.closePath();
      ctx.fillStyle = pileFill;
      ctx.fill();
    };

    const frame = (now: number) => {
      rafId = requestAnimationFrame(frame);
      const dt = (now - lastTime) / 1000;
      lastTime = now;
      // The wind fades out once the pointer stops moving.
      if (havePointer) {
        const idle = now - lastMove;
        if (idle > 60) {
          const fade = Math.exp(-6 * dt);
          pvx *= fade;
          pvy *= fade;
        }
        if (Math.abs(pvx) > 1 || Math.abs(pvy) > 1) applyPointer(flakes, px, py, pvx, pvy, WIND_RADIUS);
      }
      stepFlakes(flakes, dt, width, height, now / 1000);

      // Where is the ground? Look at most every 250 ms, then ease towards it so scrolling does not make it jump.
      if (now - lastBaselineCheck > BASELINE_EVERY) readBaseline();
      baseline += (baselineTarget - baseline) * Math.min(1, dt * 8);

      // A flake that reaches the drift lands on it and a new one starts at the top.
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        if (shouldLand(f.y, f.size, baseline, pileHeightAt(pile, f.x))) {
          landOnPile(pile, f.x, f.size, PILE_MAX_HEIGHT);
          f.y = -f.size;
          f.x = Math.random() * width;
        }
      }
      settlePile(pile, dt, PILE_MAX_HEIGHT);
      draw();
    };

    const start = () => {
      if (running || document.hidden) return;
      running = true;
      lastTime = performance.now();
      rafId = requestAnimationFrame(frame);
    };
    const stop = () => {
      running = false;
      cancelAnimationFrame(rafId);
    };

    const onVisibility = () => (document.hidden ? stop() : start());

    const onPointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (havePointer) {
        const dt = Math.max((now - lastMove) / 1000, 0.008);
        // smoothed velocity: blend the new speed into the old one
        pvx = pvx * 0.6 + ((e.clientX - px) / dt) * 0.4;
        pvy = pvy * 0.6 + ((e.clientY - py) / dt) * 0.4;
      }
      px = e.clientX;
      py = e.clientY;
      lastMove = now;
      havePointer = true;
    };

    readColour();
    resize();

    // Watch for the light/dark switch so the flake colour follows.
    const observer = new MutationObserver(() => {
      readColour();
      if (!running) draw();
    });
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });

    window.addEventListener("resize", resize);
    window.addEventListener("scroll", onScroll, { passive: true });

    if (reduceMotion) {
      draw(); // one still picture: no loop, no pointer, no tab listener
    } else {
      document.addEventListener("visibilitychange", onVisibility);
      if (!touchOnly) window.addEventListener("pointermove", onPointerMove, { passive: true });
      start();
    }

    return () => {
      stop();
      observer.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("visibilitychange", onVisibility);
      delete root.dataset.snow;
    };
  }, []);

  return <canvas ref={canvasRef} className="snow-canvas" aria-hidden="true" />;
}

export default SnowField;
