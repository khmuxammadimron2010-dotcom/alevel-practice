"use client";
// The bulk "keep AI mark" bar above the review list. The checkboxes live in the table rows (outside this form) and
// belong to it through their form="bulk-keep-form" attribute, so the table can stay a plain server-rendered page.
// This file only calls the staff action (which calls requireStaff again); it never touches the database or the scheme.
import { useActionState } from "react";
import { keepAiMarkBulkAction, type ReviewState } from "@/app/actions/review";

export const BULK_FORM_ID = "bulk-keep-form";
const initial: ReviewState = {};

/** Tick or untick every checkbox of this form on the page (a convenience only: the server checks every id again). */
function setAll(checked: boolean) {
  document.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][form="${BULK_FORM_ID}"]`).forEach((box) => {
    box.checked = checked;
  });
}

export function BulkKeepForm({ max }: { max: number }) {
  const [state, formAction, pending] = useActionState(keepAiMarkBulkAction, initial);
  return (
    <form id={BULK_FORM_ID} action={formAction} className="inline-form bulk-keep-bar">
      <button type="button" className="btn btn-small btn-ghost" onClick={() => setAll(true)}>Tick all on this page</button>
      <button type="button" className="btn btn-small btn-ghost" onClick={() => setAll(false)}>Untick all</button>
      <button type="submit" className="btn btn-small" disabled={pending}>Keep AI mark for the ticked answers</button>
      <span className="muted">(at most {max} at a time)</span>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.done && <p className="success" role="status">{state.done}</p>}
    </form>
  );
}
