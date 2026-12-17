"use client";
// The one form around all the questions of a test being checked. It only calls the staff actions (which check on the
// server who is calling and which subjects they check); it never touches the database or the marking scheme.
// The actions are dispatched by hand, so the browser never clears the boxes: what was typed stays after an error.
import { startTransition, useActionState, useState } from "react";
import { unstable_rethrow } from "next/navigation";
import { finishCheckAction, saveCheckDraftAction, type CheckState } from "@/app/actions/checking";

const initial: CheckState = {};

const NOT_REACHED: CheckState = {
  error: "The server could not be reached or had a problem. Your marks are still on this page: check your connection and try again.",
};

/** A failed request becomes a message instead of an error page (which would throw away everything typed). */
function keepOnFailure(action: (prev: CheckState, data: FormData) => Promise<CheckState>) {
  return async (prev: CheckState, data: FormData): Promise<CheckState> => {
    try {
      return await action(prev, data);
    } catch (err) {
      unstable_rethrow(err); // the redirect after a successful finish (or to the login page) is not a failure
      return NOT_REACHED;
    }
  };
}

const draftKeeping = keepOnFailure(saveCheckDraftAction);
const finishKeeping = keepOnFailure(finishCheckAction);

export function CheckForm({ attemptId, canFinish = true, children }: { attemptId: number; canFinish?: boolean; children: React.ReactNode }) {
  const [draft, saveDraft, saving] = useActionState(draftKeeping, initial);
  const [final, finish, finishing] = useActionState(finishKeeping, initial);
  const [last, setLast] = useState<"draft" | "finish">("draft");
  const state = last === "finish" ? final : draft;
  const busy = saving || finishing;

  function send(form: HTMLFormElement, kind: "draft" | "finish") {
    const data = new FormData(form);
    setLast(kind);
    startTransition(() => (kind === "finish" ? finish : saveDraft)(data));
  }

  /** Ask before sending, but only when every box is filled in (otherwise the server just lists what is missing). */
  function onFinish(form: HTMLFormElement) {
    const empty = [...form.querySelectorAll<HTMLInputElement>("input[data-mark]")].some((box) => box.value.trim() === "");
    if (!empty && !window.confirm("Send the marks to the student? The test then leaves the list.")) return;
    send(form, "finish");
  }

  return (
    <form
      action={saveDraft}
      onSubmit={(event) => {
        event.preventDefault(); // the Enter key and "Save for later"
        send(event.currentTarget, "draft");
      }}
    >
      <input type="hidden" name="attempt_id" value={attemptId} />
      {children}
      <div className="card section ck-actions">
        {!busy && state.error && (
          <div className="error" role="alert">
            <p>{state.error}</p>
            {state.problems && (
              <ul>
                {state.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {!busy && state.done && <p className="success" role="status">{state.done}</p>}
        <div className="row-actions">
          <button type="submit" className="btn btn-ghost" disabled={busy}>
            {saving ? "Saving…" : "Save for later"}
          </button>
          {canFinish && (
            <button type="button" className="btn" disabled={busy} onClick={(event) => onFinish(event.currentTarget.form!)}>
              {finishing ? "Sending…" : "Finish checking and send to student"}
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
