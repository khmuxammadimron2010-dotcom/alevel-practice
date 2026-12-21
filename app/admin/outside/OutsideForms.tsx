"use client";
// The buttons on /admin/outside. They only call the Hakimov's actions (app/actions/outside.ts), which check on the
// server who is calling; this file never touches the database.
import { useActionState } from "react";
import { approveOutsideAction, deactivateOutsideAction, rejectOutsideAction, type OutsideActionState } from "@/app/actions/outside";

const initial: OutsideActionState = {};
const ACTIONS = { approve: approveOutsideAction, reject: rejectOutsideAction, deactivate: deactivateOutsideAction } as const;
const LABELS = { approve: "Approve", reject: "Reject", deactivate: "Deactivate" } as const;
const CONFIRM = {
  approve: (name: string, verified: boolean) =>
    verified ? null : `${name}'s email has NOT been verified (anyone can type any email when signing up). Check the contact number before you approve. Approve anyway?`,
  reject: (name: string) => `Reject ${name}? They will not be able to use the site.`,
  deactivate: (name: string) => `Deactivate ${name}? They are blocked on their next page load.`,
} as const;

/** Approve / Reject / Deactivate for one outside person. */
export function OutsideStatusButton({ userId, name, kind, label, emailVerified = true }: { userId: number; name: string; kind: keyof typeof ACTIONS; label?: string; emailVerified?: boolean }) {
  const [state, formAction, pending] = useActionState(ACTIONS[kind], initial);
  const ask = CONFIRM[kind](name, emailVerified);
  return (
    <form
      action={formAction}
      className="inline-form"
      onSubmit={(event) => {
        if (ask && !window.confirm(ask)) event.preventDefault();
      }}
    >
      <input type="hidden" name="user_id" value={userId} />
      <button type="submit" className={kind === "approve" ? "btn btn-small" : "btn btn-small btn-ghost"} disabled={pending}>
        {pending ? "Saving…" : (label ?? LABELS[kind])}
      </button>
      {state.error && <span className="error" role="alert">{state.error}</span>}
    </form>
  );
}
