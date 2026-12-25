"use client";
import { useActionState } from "react";
import { changeDraftAction } from "@/app/actions/photo-drafts";

/** One small button about one photo question (see changeDraftAction for what each `what` does). */
export function SmallButton({ id, what, label }: { id: number; what: "keep" | "again" | "bigger" | "remove"; label: string }) {
  const [state, formAction, pending] = useActionState(changeDraftAction, {});
  return (
    <form action={formAction}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="what" value={what} />
      <button type="submit" className="btn btn-small btn-ghost" disabled={pending}>{label}</button>
      {state.error && <span className="error" role="alert">{state.error}</span>}
    </form>
  );
}
