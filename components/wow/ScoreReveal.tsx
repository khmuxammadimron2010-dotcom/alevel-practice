"use client";
// The score at the top of a finished test: a ring fills up while the number counts, then the celebration (if the score
// earned one, see celebrationLevel). The whole show plays the FIRST time this result is opened in this browser; after
// that the page simply shows the score. The real score is always in the page for screen readers and without JavaScript.
import { useEffect, useState } from "react";
import { celebrationLevel } from "@/lib/wow/shapes";
import { Confetti } from "./Confetti";
import { CountUp } from "./CountUp";
import { wowAllowed } from "./motion";

const RING_MS = 1500;

export function ScoreReveal({ attemptId, mark, max }: { attemptId: number; mark: number; max: number }) {
  const percent = Math.round((100 * mark) / max);
  const level = celebrationLevel(percent);
  const [party, setParty] = useState(false);

  useEffect(() => {
    if (level === 0 || !wowAllowed()) return;
    const key = `dis-seen-result-${attemptId}`;
    try {
      if (localStorage.getItem(key)) return;
    } catch {
      // storage is blocked: celebrate every time
    }
    const timer = setTimeout(() => {
      setParty(true);
      try {
        localStorage.setItem(key, "1");
      } catch {
        // see above
      }
    }, RING_MS - 150);
    return () => clearTimeout(timer);
  }, [attemptId, level]);

  return (
    <div className="wow-score">
      <div className={level === 3 ? "wow-ring wow-ring-top" : "wow-ring"}>
        <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
          <circle className="wow-ring-track" cx="60" cy="60" r="52" />
          {/* pathLength=1: the dash offset is simply "how much is missing"; the CSS animation starts from empty. */}
          {percent > 0 && <circle className="wow-ring-fill" cx="60" cy="60" r="52" pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - percent / 100} />}
        </svg>
        <p className="wow-ring-number" aria-hidden="true"><CountUp value={percent} ms={RING_MS} silent />%</p>
      </div>
      <p className="big-score">
        <span aria-hidden="true"><CountUp value={mark} ms={RING_MS} silent /> / {max}</span>
        {/* the whole score as one sentence, for screen readers */}
        <span className="wow-sr">{`${mark} / ${max} (${percent}%)`}</span>
      </p>
      {party && level > 0 && <Confetti level={level as 1 | 2 | 3} onDone={() => setParty(false)} />}
    </div>
  );
}
