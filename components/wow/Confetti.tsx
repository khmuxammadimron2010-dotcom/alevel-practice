"use client";
// The celebration for a good result: two cannons fire maths symbols and paper from the bottom corners, and 90 % or more
// also gets fireworks. Runs once for a few seconds on a see-through canvas over the page (it never blocks a click), then
// removes itself. Colours come from the theme (globals.css), never from here.
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

const SYMBOLS = ["π", "∑", "√", "∫", "Δ", "∞", "λ", "θ", "A*"];
const COLOUR_ROLES = ["--spark", "--brand", "--accent", "--spark", "--link"];

type Bit = { x: number; y: number; vx: number; vy: number; turn: number; spin: number; size: number; colour: string; text: string | null; life: number; age: number; spark: boolean };

export function Confetti({ level, onDone }: { level: 1 | 2 | 3; onDone: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    const canvas = ref.current;
    const pen = canvas?.getContext("2d");
    if (!canvas || !pen) return;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    canvas.width = w * scale;
    canvas.height = h * scale;
    pen.scale(scale, scale);
    const style = getComputedStyle(document.documentElement);
    const colours = COLOUR_ROLES.map((role) => style.getPropertyValue(role).trim());
    const family = getComputedStyle(document.body).fontFamily;
    const any = <T,>(list: T[]) => list[Math.floor(Math.random() * list.length)];

    const bits: Bit[] = [];
    const small = w < 700;
    const cannon = (side: -1 | 1) => {
      const count = Math.round((level === 1 ? 26 : level === 2 ? 55 : 80) * (small ? 0.6 : 1));
      for (let i = 0; i < count; i++) {
        const angle = -Math.PI / 2 + side * -(0.08 + Math.random() * 0.6);
        const speed = h * (1.35 + Math.random() * 1.25);
        const symbol = Math.random() < 0.4;
        bits.push({ x: side === -1 ? -10 : w + 10, y: h * 0.96, vx: Math.cos(angle) * speed * (small ? 0.6 : 1), vy: Math.sin(angle) * speed, turn: Math.random() * 6, spin: (Math.random() - 0.5) * 12, size: symbol ? 16 + Math.random() * 16 : 6 + Math.random() * 6, colour: any(colours), text: symbol ? any(SYMBOLS) : null, life: 3.6, age: 0, spark: false });
      }
    };
    const firework = () => {
      const [cx, cy] = [w * (0.2 + Math.random() * 0.6), h * (0.14 + Math.random() * 0.3)];
      const colour = any(colours);
      for (let i = 0; i < 90; i++) {
        const a = (i / 90) * Math.PI * 2;
        const speed = (i % 2 ? 340 : 200) * (0.8 + Math.random() * 0.35); // two loose rings
        bits.push({ x: cx, y: cy, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, turn: 0, spin: 0, size: 3, colour: i % 2 ? colour : colours[0], text: null, life: 1.25, age: 0, spark: true });
      }
    };
    const plan: [number, () => void][] = [[0, () => cannon(-1)], [0, () => cannon(1)]];
    if (level >= 2) plan.push([0.55, () => cannon(-1)], [0.55, () => cannon(1)]);
    if (level === 3) for (let i = 0; i < 6; i++) plan.push([0.5 + i * 0.38, firework]);

    let frame = 0;
    let clock = 0;
    let last = performance.now();
    const draw = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.033);
      last = now;
      clock += dt;
      while (plan.length && plan[0][0] <= clock) plan.shift()![1]();
      pen.clearRect(0, 0, w, h);
      for (let i = bits.length - 1; i >= 0; i--) {
        const b = bits[i];
        b.age += dt;
        if (b.age > b.life || b.y > h + 60) {
          bits.splice(i, 1);
          continue;
        }
        const air = Math.exp((b.spark ? -2.4 : -1.15) * dt);
        b.vx *= air;
        b.vy = b.vy * air + (b.spark ? 120 : h * 1.05) * dt;
        b.x += b.vx * dt + (b.spark ? 0 : Math.sin(b.age * 5 + b.turn) * 0.6);
        b.y += b.vy * dt;
        b.turn += b.spin * dt;
        pen.globalAlpha = Math.min(1, (b.life - b.age) * (b.spark ? 1.4 : 2));
        pen.fillStyle = b.colour;
        if (b.spark) {
          pen.fillRect(b.x, b.y, b.size, b.size);
          pen.globalAlpha *= 0.35; // a short tail
          pen.fillRect(b.x - b.vx * 0.03, b.y - b.vy * 0.03, b.size, b.size);
          continue;
        }
        pen.save();
        pen.translate(b.x, b.y);
        pen.rotate(b.text ? Math.sin(b.turn) * 0.6 : b.turn);
        if (b.text) {
          pen.font = `800 ${b.size}px ${family}`;
          pen.fillText(b.text, 0, 0);
        } else {
          pen.scale(1, Math.cos(b.turn * 1.7)); // paper turning over
          pen.fillRect(-b.size / 2, -b.size / 3, b.size, b.size * 0.66);
        }
        pen.restore();
      }
      if (bits.length === 0 && plan.length === 0) done.current();
      else frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [level]);

  // straight into <body>, so no animated parent can move it
  return createPortal(<canvas ref={ref} className="wow-confetti" aria-hidden="true" />, document.body);
}
