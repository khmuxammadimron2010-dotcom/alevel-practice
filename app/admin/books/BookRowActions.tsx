"use client";
// The per-row buttons on /admin/books: Hide / Show, Move up / down, Delete (with a confirm step). They only call the staff actions
// in app/actions/books.ts, which check on the server who is calling and who owns the book; this file never touches the database.
import { useActionState } from "react";
import { deleteBookAction, moveBookAction, setBookHiddenAction, type BookActionState } from "@/app/actions/books";

const initial: BookActionState = {};

export function BookRowActions({ id, title, hidden }: { id: number; title: string; hidden: boolean }) {
  const [hideState, hideAction, hidePending] = useActionState(setBookHiddenAction, initial);
  const [moveState, moveAction, movePending] = useActionState(moveBookAction, initial);
  const [deleteState, deleteAction, deletePending] = useActionState(deleteBookAction, initial);
  const error = hideState.error || moveState.error || deleteState.error;

  return (
    <div className="bk-row-actions">
      <form action={hideAction} className="inline-form">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="hidden" value={hidden ? "0" : "1"} />
        <button type="submit" className="btn btn-small btn-ghost" disabled={hidePending}>{hidden ? "Show" : "Hide"}</button>
      </form>
      <form action={moveAction} className="inline-form">
        <input type="hidden" name="id" value={id} />
        <button type="submit" name="direction" value="up" className="btn btn-small btn-ghost" disabled={movePending} aria-label={`Move ${title} up`}>Move up</button>
        <button type="submit" name="direction" value="down" className="btn btn-small btn-ghost" disabled={movePending} aria-label={`Move ${title} down`}>Move down</button>
      </form>
      <form
        action={deleteAction}
        className="inline-form"
        onSubmit={(event) => {
          // Two steps: nothing is deleted unless the person confirms.
          if (!window.confirm(`Delete "${title}"? The book and its uploaded file are removed for everyone. This cannot be undone.`)) event.preventDefault();
        }}
      >
        <input type="hidden" name="id" value={id} />
        <button type="submit" className="btn btn-small btn-ghost" disabled={deletePending}>{deletePending ? "Deleting…" : "Delete"}</button>
      </form>
      {error && <span className="error" role="alert">{error}</span>}
    </div>
  );
}
