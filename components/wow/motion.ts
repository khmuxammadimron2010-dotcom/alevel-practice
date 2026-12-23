"use client";
// May this visitor see the big animations? No if the school switched motion to "reduced" / "off" on /admin/personalize,
// and no if the visitor's own device asks for reduced motion. Every component that STARTS an animation asks this first
// (ParticleCloud and Confetti only draw: they are shown by ShapeStage, CardFx and ScoreReveal, which ask).
import { useEffect, useState } from "react";

export function wowAllowed(): boolean {
  const level = document.documentElement.getAttribute("data-motion");
  return level !== "reduced" && level !== "off" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** false on the server and on the first render (so both agree), then the real answer. */
export function useWow(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setOn(wowAllowed());
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return on;
}
