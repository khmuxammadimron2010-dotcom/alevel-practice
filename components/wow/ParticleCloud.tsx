"use client";
// The living particle cloud: about 1500 dots that fly from one 3D shape to the next (lib/wow/shapes.ts), turn with the
// mouse, get out of the way of the pointer and burst when clicked. Drawn on a plain <canvas>, no library.
//
// Kept cheap on purpose:
//  - it stops completely while it is off screen or the browser tab is hidden,
//  - a phone gets fewer dots, and a slow computer drops to half the dots by itself,
//  - decoration only: aria-hidden, no layout, nothing waits for it.
// Colours are never written here: the dots use the CSS `color` of the canvas and its --cloud-accent (globals.css).
import { useEffect, useRef } from "react";
import { makeShape, rippleHeight, type Shape, type ShapeName } from "@/lib/wow/shapes";

const FAR = 3.2; // distance of the "camera"

type Props = { shape: ShapeName; className?: string; dots?: number; zoom?: number };

export function ParticleCloud({ shape, className = "wow-cloud", dots = 1500, zoom = 1 }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const goTo = useRef<((name: ShapeName) => void) | null>(null);
  const first = useRef(shape);

  // A new shape does not restart anything: the dots just get new places to fly to.
  useEffect(() => {
    goTo.current?.(shape);
  }, [shape]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const pen = canvas?.getContext("2d");
    if (!canvas || !pen) return;

    const total = window.matchMedia("(max-width: 760px)").matches ? Math.round(dots * 0.6) : dots;
    let live = total;
    const made = new Map<ShapeName, Shape>();
    const get = (name: ShapeName) => {
      let s = made.get(name);
      if (!s) made.set(name, (s = makeShape(name, total)));
      return s;
    };
    let current: ShapeName = first.current;
    let target = get(current);

    // Every dot starts far away in a random direction, so the first shape assembles out of nothing.
    const pos = new Float32Array(total * 3);
    const vel = new Float32Array(total * 3);
    const pull = new Float32Array(total); // each dot has its own speed: the shape arrives as a swarm, not as a block
    for (let i = 0; i < total; i++) {
      for (let k = 0; k < 3; k++) pos[i * 3 + k] = (Math.random() - 0.5) * 5;
      pull[i] = 14 + Math.random() * 34;
    }

    const kick = (power: number) => {
      for (let i = 0; i < total; i++) {
        const [x, y, z] = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
        const d = Math.hypot(x, y, z) || 1;
        const p = power * (0.4 + Math.random());
        vel[i * 3] += (x / d) * p - (z / d) * p * 0.8; // outwards, with a swirl
        vel[i * 3 + 1] += (y / d) * p + (Math.random() - 0.5) * p * 0.6;
        vel[i * 3 + 2] += (z / d) * p + (x / d) * p * 0.8;
      }
    };
    goTo.current = (name) => {
      if (name === current) return;
      current = name;
      target = get(name);
      kick(2.6);
    };

    let width = 0;
    let height = 0;
    const measure = () => {
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      pen.setTransform(scale, 0, 0, scale, 0, 0);
    };
    measure();

    let main = "";
    let accent = "";
    const readColours = () => {
      const style = getComputedStyle(canvas);
      main = style.color;
      accent = style.getPropertyValue("--cloud-accent").trim() || main;
    };

    // The pointer: where it is over the picture, and how far the cloud leans towards it.
    let mouseX = -9999;
    let mouseY = -9999;
    let leanX = 0;
    let leanY = 0;
    let wantX = 0;
    let wantY = 0;
    const onMove = (e: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      mouseX = e.clientX - box.left;
      mouseY = e.clientY - box.top;
      // the whole window steers it a little, so it reacts before the pointer even reaches it
      wantY = Math.max(-1, Math.min(1, (mouseX - box.width / 2) / 500)) * 0.9;
      wantX = Math.max(-1, Math.min(1, (mouseY - box.height / 2) / 400)) * 0.5;
    };
    const onClick = () => kick(7);

    let frame = 0;
    let last = 0;
    let clock = 0;
    let slow = 0;
    let tick = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const gap = now - last;
      last = now;
      if (gap > 250) return; // just came back: do not jump
      const dt = Math.min(gap / 1000, 0.033);
      clock += dt;
      // Too slow for a second? Half the dots. The shape still reads, and the page stays smooth.
      slow = gap > 30 ? slow + 1 : Math.max(0, slow - 1);
      if (slow > 45 && live > 400) {
        live = Math.round(live / 2);
        slow = 0;
      }
      if (tick++ % 30 === 0) readColours(); // follows the light / dark switch

      leanX += (wantX - leanX) * 0.06;
      leanY += (wantY - leanY) * 0.06;
      const [sy, cy] = [Math.sin(clock * 0.45 + leanY), Math.cos(clock * 0.45 + leanY)];
      const tilt = 0.32 + leanX;
      const [sx, cx] = [Math.sin(tilt), Math.cos(tilt)];
      const size = Math.min(width, height) * 0.46 * zoom;
      const drag = Math.exp(-6.2 * dt);
      const isWave = current === "wave";
      const goal = target.points;

      pen.clearRect(0, 0, width, height);
      for (let i = 0; i < live; i++) {
        const j = i * 3;
        const gx = goal[j];
        const gz = goal[j + 2];
        const gy = isWave ? rippleHeight(Math.hypot(gx, gz), clock) : goal[j + 1];
        const k = pull[i] * dt;
        vel[j] = (vel[j] + (gx - pos[j]) * k) * drag;
        vel[j + 1] = (vel[j + 1] + (gy - pos[j + 1]) * k) * drag;
        vel[j + 2] = (vel[j + 2] + (gz - pos[j + 2]) * k) * drag;
        pos[j] += vel[j] * dt;
        pos[j + 1] += vel[j + 1] * dt;
        pos[j + 2] += vel[j + 2] * dt;

        // turn around the upright axis, tilt, then perspective
        const x1 = pos[j] * cy + pos[j + 2] * sy;
        const z1 = pos[j + 2] * cy - pos[j] * sy;
        const y2 = pos[j + 1] * cx - z1 * sx;
        const z2 = pos[j + 1] * sx + z1 * cx;
        const depth = FAR / (FAR + z2);
        if (depth <= 0) continue;
        let px = width / 2 + x1 * size * depth;
        let py = height / 2 - y2 * size * depth;
        // make room for the pointer
        const dx = px - mouseX;
        const dy = py - mouseY;
        const near = dx * dx + dy * dy;
        if (near < 3600) {
          const d = Math.sqrt(near) || 1;
          const push = ((60 - d) / 60) * 26;
          px += (dx / d) * push;
          py += (dy / d) * push;
        }
        const hot = target.accent[i] === 1;
        const dot = (hot ? 2.3 : 1.75) * depth * depth;
        pen.globalAlpha = Math.max(0.12, Math.min(1, depth * depth * depth * 0.8 - 0.05));
        pen.fillStyle = hot ? accent : main;
        pen.fillRect(px - dot / 2, py - dot / 2, dot, dot);
      }
      pen.globalAlpha = 1;
    };

    // Run only while it can be seen.
    let seen = false;
    const sync = () => {
      cancelAnimationFrame(frame);
      if (seen && document.visibilityState === "visible") {
        last = performance.now();
        frame = requestAnimationFrame(draw);
      }
    };
    const watcher = new IntersectionObserver(([entry]) => {
      seen = entry.isIntersecting;
      sync();
    });
    watcher.observe(canvas);
    const resizer = new ResizeObserver(measure);
    resizer.observe(canvas);
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("pointermove", onMove, { passive: true });
    canvas.addEventListener("click", onClick);
    return () => {
      cancelAnimationFrame(frame);
      watcher.disconnect();
      resizer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("click", onClick);
      goTo.current = null;
    };
  }, [dots, zoom]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
