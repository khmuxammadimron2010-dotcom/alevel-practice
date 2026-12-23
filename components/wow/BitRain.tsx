"use client";
// Computer Science only: ones and zeros rain through the card, and the bits near the mouse flip and light up.
// Shown by CardFx while the card is pointed at. Faint on the left, where the text is.
import { useEffect, useRef } from "react";

const CELL = 14; // pixels per bit
const TAIL = 9; // bits behind the bright one

export function BitRain() {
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
    const style = getComputedStyle(canvas);
    const [main, accent] = [style.color, style.getPropertyValue("--cloud-accent").trim() || style.color];
    pen.font = `700 ${CELL - 2}px ui-monospace, Consolas, monospace`;
    pen.textAlign = "center";
    pen.textBaseline = "middle";

    const cols = Math.ceil(w / CELL);
    const rows = Math.ceil(h / CELL);
    const bits = Array.from({ length: cols * rows }, () => (Math.random() < 0.5 ? "0" : "1"));
    // each column has one drop falling at its own speed (in bits per second)
    const drops = Array.from({ length: cols }, () => ({ y: -Math.random() * (rows + 4), speed: 9 + Math.random() * 16 }));
    let [mx, my] = [-999, -999];
    const move = (e: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      [mx, my] = [((e.clientX - box.left) / box.width) * w, ((e.clientY - box.top) / box.height) * h];
    };
    window.addEventListener("pointermove", move, { passive: true });

    let frame = 0;
    let last = performance.now();
    const draw = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      pen.clearRect(0, 0, w, h);
      for (let c = 0; c < cols; c++) {
        const drop = drops[c];
        drop.y += drop.speed * dt;
        if (drop.y - TAIL > rows) drop.y = -Math.random() * 5;
        const x = (c + 0.5) * CELL;
        const side = 0.1 + 0.9 * (x / w) ** 1.6;
        for (let r = 0; r < rows; r++) {
          const y = (r + 0.5) * CELL;
          const behind = drop.y - r;
          const tail = behind >= 0 && behind < TAIL ? 1 - behind / TAIL : 0;
          const near = Math.max(0, 1 - Math.hypot(x - mx, y - my) / 62);
          const light = Math.max(tail * 0.8, near);
          if (light <= 0.03) continue;
          const i = r * cols + c;
          if (Math.random() < 0.02 + near * 0.18) bits[i] = bits[i] === "0" ? "1" : "0";
          pen.globalAlpha = Math.min(1, light * side);
          pen.fillStyle = near > 0.25 || behind < 1 ? accent : main;
          pen.fillText(bits[i], x, y);
        }
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
    };
  }, []);
  return <canvas ref={ref} className="wow-bits" aria-hidden="true" />;
}
