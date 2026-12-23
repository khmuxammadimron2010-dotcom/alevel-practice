"use client";
// Put inside a subject card: while a mouse is over the card, it leans towards the pointer, a soft light follows, and the
// subject's own shape (DNA for Biology...) flies together in the corner. Nothing happens on a touch screen or with
// reduced motion, and nothing is drawn until the card is pointed at. Computer Science (the cube) also gets raining bits;
// `bitsOnly` is for its topic rows, which are too low for a shape.
import { useEffect, useRef, useState } from "react";
import type { ShapeName } from "@/lib/wow/shapes";
import { BitRain } from "./BitRain";
import { ParticleCloud } from "./ParticleCloud";
import { wowAllowed } from "./motion";

export function CardFx({ shape, bitsOnly = false }: { shape: ShapeName; bitsOnly?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [on, setOn] = useState(false);

  useEffect(() => {
    const card = ref.current?.parentElement;
    if (!card) return;
    const enter = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && wowAllowed()) setOn(true);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || !wowAllowed()) return;
      const box = card.getBoundingClientRect();
      const x = (e.clientX - box.left) / box.width;
      const y = (e.clientY - box.top) / box.height;
      card.style.setProperty("--tilt-x", `${((0.5 - y) * 12).toFixed(2)}deg`);
      card.style.setProperty("--tilt-y", `${((x - 0.5) * 14).toFixed(2)}deg`);
      card.style.setProperty("--light-x", `${(x * 100).toFixed(1)}%`);
      card.style.setProperty("--light-y", `${(y * 100).toFixed(1)}%`);
    };
    const leave = () => {
      setOn(false);
      for (const name of ["--tilt-x", "--tilt-y", "--light-x", "--light-y"]) card.style.removeProperty(name);
    };
    card.addEventListener("pointerenter", enter);
    card.addEventListener("pointermove", move);
    card.addEventListener("pointerleave", leave);
    return () => {
      card.removeEventListener("pointerenter", enter);
      card.removeEventListener("pointermove", move);
      card.removeEventListener("pointerleave", leave);
    };
  }, []);

  return (
    <span ref={ref} className="wow-card-fx" data-bits={shape === "cube" ? "" : undefined} aria-hidden="true">
      {on && shape === "cube" && <BitRain />}
      {on && !bitsOnly && <ParticleCloud shape={shape} className="wow-card-cloud" dots={520} />}
    </span>
  );
}
