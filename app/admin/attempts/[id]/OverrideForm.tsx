"use client";
// The two controls under each answer on the teacher's attempt page. They only call the admin actions
// (which call requireAdmin again); this file never touches the database or the marking scheme.
import { useActionState } from "react";
import { keepAiMarkAction, overrideMarkAction, type ReviewState } from "@/app/actions/review";

const initial: ReviewState = {};

/** Override the mark and the feedback. The server re-checks the mark (whole number, 0 up to the maximum). */
export function OverrideForm({ answerId, maxMarks, mark, feedback }: { answerId: number; maxMarks: number; mark: number | null; feedback: string | null }) {
  const [state, formAction, pending] = useActionState(overrideMarkAction, initial);
  return (
    <form action={formAction} className="form review-form">
      <input type="hidden" name="answer_id" value={answerId} />
      <label>
        Your mark <span className="muted">(a whole number from 0 to {maxMarks})</span>
        <input type="number" name="mark" min={0} max={maxMarks} step={1} defaultValue={mark ?? ""} required className="mark-input" />
      </label>
      <label>
        Feedback for the student <span className="muted">(they will see this)</span>
        <textarea name="feedback" rows={3} maxLength={2000} defaultValue={feedback ?? ""} />
      </label>
      <div className="toolbar">
        <button type="submit" className="btn btn-small" disabled={pending}>Save my mark</button>
      </div>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.done && <p className="success" role="status">{state.done}</p>}
    </form>
  );
}

/** "Mark as reviewed, keep AI mark": the AI's mark is fine, just remove the "needs review" flag. */
export function KeepAiButton({ answerId }: { answerId: number }) {
  const [state, formAction, pending] = useActionState(keepAiMarkAction, initial);
  return (
    <form action={formAction} className="inline-form">
      <input type="hidden" name="answer_id" value={answerId} />
      <button type="submit" className="btn btn-small btn-ghost" disabled={pending}>Mark as reviewed, keep AI mark</button>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.done && <p className="success" role="status">{state.done}</p>}
    </form>
  );
}
