"use client";
// The "Ask AI for a suggestion" button under one question. It only shows a suggestion; the teacher decides: "Use this mark"
// copies the mark and feedback into the boxes (nothing is saved until "Save for later").
import { useState } from "react";
import { suggestMarkAction } from "@/app/actions/ai-suggest";
import type { Suggestion } from "@/lib/ai-suggest-types";

export function AiSuggest({ attemptId, answerId }: { attemptId: number; answerId: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [s, setS] = useState<Suggestion | null>(null);

  async function ask() {
    setBusy(true);
    setError(null);
    try {
      const r = await suggestMarkAction(attemptId, answerId);
      if (r.ok) setS(r.suggestion);
      else setError(r.error);
    } catch {
      setError("The server could not be reached. Try again.");
    }
    setBusy(false);
  }

  function use(button: HTMLButtonElement) {
    const form = button.form;
    if (!form || !s) return;
    const mark = form.elements.namedItem(`mark_${answerId}`) as HTMLInputElement | null;
    const feedback = form.elements.namedItem(`feedback_${answerId}`) as HTMLTextAreaElement | null;
    if (mark) mark.value = String(s.mark);
    if (feedback && !feedback.value.trim()) feedback.value = s.feedback;
  }

  return (
    <div className="ai-suggest">
      <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={ask}>
        {busy ? "Asking the AI…" : "Ask AI for a suggestion"}
      </button>
      {error && <p className="error" role="alert">{error}</p>}
      {s && (
        <div role="status">
          <p>
            <strong>AI suggests {s.mark} / {s.maxMarks}.</strong> It can be wrong: you decide.
            {s.needsReview && <> The AI is unsure{s.reason ? `: ${s.reason}` : ""}.</>}
          </p>
          {s.points.length > 0 && <ul>{s.points.map((p) => <li key={p}>{p}</li>)}</ul>}
          <p className="muted">{s.feedback}</p>
          <button type="button" className="btn btn-small" onClick={(e) => use(e.currentTarget)}>Use this mark</button>
        </div>
      )}
    </div>
  );
}
