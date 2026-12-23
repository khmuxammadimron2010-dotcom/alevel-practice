"use client";
// The particle cloud on a stage: it turns into the next shape every few seconds. Used on the log-in / register side panel
// and in the greeting on the student home page (there it only shows the subjects the school really teaches).
// Without animation (reduced motion, switched off, or no JavaScript) it shows `children`, the drawn picture, instead.
import { useEffect, useState } from "react";
import { SHAPE_LABELS, type ShapeName } from "@/lib/wow/shapes";
import { ParticleCloud } from "./ParticleCloud";
import { useWow } from "./motion";

/** The register form sends the name being typed with this event; a stage with `spells` writes it in dots. */
export const SPELL_EVENT = "dis-spell";

const EVERY_MS = 5200;

type Props = { shapes: ShapeName[]; captions?: boolean; spells?: boolean; dots?: number; zoom?: number; className?: string; children?: React.ReactNode };

export function ShapeStage({ shapes, captions = false, spells = false, dots, zoom, className = "wow-stage", children }: Props) {
  const wow = useWow();
  const [step, setStep] = useState(0);
  const [word, setWord] = useState("");

  useEffect(() => {
    if (!wow || shapes.length < 2) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") setStep((s) => s + 1);
    }, EVERY_MS);
    return () => clearInterval(timer);
  }, [wow, shapes.length]);

  useEffect(() => {
    if (!wow || !spells) return;
    const onSpell = (e: Event) => setWord(String((e as CustomEvent).detail ?? ""));
    window.addEventListener(SPELL_EVENT, onSpell);
    return () => window.removeEventListener(SPELL_EVENT, onSpell);
  }, [wow, spells]);

  if (!wow) return <div className={className}>{children}</div>;
  const shape = shapes[step % shapes.length];
  const label = SHAPE_LABELS[shape];
  return (
    <div className={className}>
      <ParticleCloud shape={word ? `word:${word}` : shape} dots={dots} zoom={zoom} />
      {captions && !word && (
        // the key restarts the little fade for every new caption
        <p className="wow-caption" key={step} aria-hidden="true">
          <strong>{label.subject}</strong> {label.title}
        </p>
      )}
    </div>
  );
}
