"use client";
// The canvas behind a subject card: runs the subject's own scene (scenes.ts) and tells it where the mouse is.
// Shown by CardFx only while the card is pointed at, so at most one of them runs at a time.
import { useEffect, useRef } from "react";
import type { SceneName } from "@/lib/wow/shapes";
import { SCENES } from "./scenes";

export function SubjectScene({ scene }: { scene: SceneName }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const pen = canvas?.getContext("2d");
    if (!canvas || !pen) return;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    canvas.width = w * scale;
    canvas.height = h * scale;
    pen.scale(scale, scale);
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    const style = getComputedStyle(canvas);
    const draw = SCENES[scene]({ pen, w, h, main: style.color, accent: style.getPropertyValue("--cloud-accent").trim() || style.color });

    // the scene follows the mouse softly instead of jumping after it
    let [toX, toY] = [w * 0.75, h * 0.5];
    let [x, y] = [toX, toY];
    const move = (e: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      [toX, toY] = [((e.clientX - box.left) / box.width) * w, ((e.clientY - box.top) / box.height) * h];
    };
    window.addEventListener("pointermove", move, { passive: true });

    const start = performance.now();
    let last = start;
    const tick = (now: number) => {
      const dt = Math.min(Math.max(0, now - last) / 1000, 0.05);
      last = now;
      const follow = 1 - Math.exp(-dt * 14);
      x += (toX - x) * follow;
      y += (toY - y) * follow;
      pen.globalAlpha = 1;
      pen.clearRect(0, 0, w, h);
      draw((now - start) / 1000, dt, x, y);
      frame = requestAnimationFrame(tick);
    };
    let frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
    };
  }, [scene]);
  return <canvas ref={ref} className="wow-scene" aria-hidden="true" />;
}
