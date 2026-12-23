"use client";
// A number that counts up from 0 once, when it first appears. The server sends the REAL number (so it is right without
// JavaScript and for screen readers); the counting only changes the visible copy for a moment.
import { useEffect, useState } from "react";
import { wowAllowed } from "./motion";

/** `silent`: the caller already gives screen readers the number (as part of a longer text). */
export function CountUp({ value, ms = 900, delay = 0, silent = false }: { value: number; ms?: number; delay?: number; silent?: boolean }) {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    if (value <= 0 || !wowAllowed()) {
      setShown(value);
      return;
    }
    let frame = 0;
    const start = performance.now() + delay;
    setShown(0);
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / ms));
      setShown(Math.round(value * (1 - (1 - t) ** 3)));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    // A hidden tab pauses the frames: make sure the real number always ends up on the page.
    const safety = setTimeout(() => setShown(value), delay + ms + 400);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(safety);
    };
  }, [value, ms, delay]);
  return (
    <>
      <span aria-hidden="true" className="wow-number">{shown}</span>
      {!silent && <span className="wow-sr">{value}</span>}
    </>
  );
}
