"use client";
// The Hakimov's "Retire" / "Restore" button on one row of the question list (app/admin/questions/page.tsx shows it to the Hakimov
// only). It never touches the database: setQuestionRetiredAction checks on the server who is calling. No confirm step, because
// nothing is deleted and the other button undoes it.
import { useActionState } from "react";
import { setQuestionRetiredAction, type RetireState } from "@/app/actions/question-retire";

const initial: RetireState = {};

export function RetireRowButton({ id, retired }: { id: number; retired: boolean }) {
  const [state, formAction, pending] = useActionState(setQuestionRetiredAction, initial);
  return (
    <form action={formAction} className="rt-row">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="retired" value={retired ? "0" : "1"} />
      <button type="submit" className="btn btn-small btn-ghost" disabled={pending} aria-label={`${retired ? "Restore" : "Retire"} question ${id}`}>
        {pending ? "Saving…" : retired ? "Restore" : "Retire"}
      </button>
      {state.error && <span className="error" role="alert">{state.error}</span>}
    </form>
  );
}
