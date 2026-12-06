"use client";
// The Hakimov's "Replace picture questions with text versions" box (app/admin/questions/page.tsx shows it to the Hakimov only). It
// never touches the database: it calls the actions in app/actions/question-retire.ts, which check on the server that the caller is
// the Hakimov. Two steps, like the "Assign questions" box: "Check" only shows numbers; the second button retires, and the server
// refuses if the number is no longer the one shown. Below it: how many are retired per subject, with a two-step "Restore all".
import { startTransition, useActionState, useState } from "react";
import { replaceQuestionsAction, restoreAllRetiredAction, type ReplaceState, type RetireState } from "@/app/actions/question-retire";

const initialReplace: ReplaceState = {};
const initialRestore: RetireState = {};

type Props = {
  /** Every subject, with how many of its questions are retired now. */
  subjects: { id: number; name: string; retired: number }[];
};

const pictures = (n: number) => `${n} picture question${n === 1 ? "" : "s"}`;

export function RetireBox({ subjects }: Props) {
  const [state, formAction, pending] = useActionState(replaceQuestionsAction, initialReplace);
  const [restoreState, restoreAction, restoring] = useActionState(restoreAllRetiredAction, initialRestore);
  const [subjectId, setSubjectId] = useState("");
  const [confirmRestore, setConfirmRestore] = useState<number | null>(null); // the subject whose "Restore all" was pressed once
  // A check is only valid for the subject it was made for; choose another and it disappears.
  const preview = state.preview && String(state.preview.subjectId) === subjectId ? state.preview : null;
  const withRetired = subjects.filter((s) => s.retired > 0);
  const totalRetired = withRetired.reduce((sum, s) => sum + s.retired, 0);

  return (
    <details className="scheme-box" open={Boolean(state.preview || state.done || state.error || restoreState.done || restoreState.error)}>
      <summary>Replace picture questions with text versions (Hakimov only){totalRetired > 0 ? `: ${totalRetired} retired` : ""}</summary>
      <p>
        Upload the text versions first (Upload CSV), then retire the picture questions they replace. A retired question is left out of
        new tests. <strong>Nothing is deleted</strong>: old tests and results stay as they are, and you can restore a question at any time.
      </p>
      <p className="muted">
        A picture question is fully covered when text questions in the same topic and level, with the same past-paper source on their
        first line (up to &quot;Question&quot; and its number), together have at least as many marks.
      </p>

      {subjects.length === 0 ? (
        <p className="muted">There are no subjects yet.</p>
      ) : (
        // onSubmit + startTransition (not the form's `action` prop), so React does not empty the form between the two steps.
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null; // which button: check or retire
            const data = new FormData(event.currentTarget, submitter);
            startTransition(() => formAction(data));
          }}
        >
          {state.error && <p className="error" role="alert">{state.error}</p>}
          {state.done && <p className="success" role="status">{state.done}</p>}

          <label>
            Subject
            <select name="subject_id" required value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
              <option value="" disabled>Choose a subject</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </label>

          {preview ? (
            <div className="card" role="status">
              <p>In {preview.subject}, among the picture questions in use:</p>
              <ul>
                <li><strong>{preview.replaceable}</strong> fully covered by text questions: these will be retired.</li>
                <li><strong>{preview.partial}</strong> only partly covered by text questions: these stay.</li>
                <li><strong>{preview.unmatched}</strong> with no text version: these stay.</li>
              </ul>
              {preview.replaceable === 0 ? (
                <p className="error">No picture question can be retired yet: upload the text questions first (Upload CSV, same subject).</p>
              ) : (
                <>
                  <input type="hidden" name="expected" value={preview.replaceable} />
                  <input type="hidden" name="expected_subject" value={preview.subjectId} />
                </>
              )}
              <div className="row-actions">
                {preview.replaceable > 0 && (
                  <button type="submit" name="step" value="apply" className="btn" disabled={pending}>
                    {pending ? "Saving…" : `Yes, retire ${pictures(preview.replaceable)}`}
                  </button>
                )}
                <button type="submit" name="step" value="check" className="btn btn-ghost" disabled={pending}>Check again</button>
              </div>
            </div>
          ) : (
            <button type="submit" name="step" value="check" className="btn btn-small" disabled={pending}>{pending ? "Checking…" : "Check"}</button>
          )}
        </form>
      )}

      {restoreState.error && <p className="error" role="alert">{restoreState.error}</p>}
      {restoreState.done && <p className="success" role="status">{restoreState.done}</p>}
      {withRetired.map((s) => (
        <form key={s.id} action={restoreAction} className="rt-restore">
          <input type="hidden" name="subject_id" value={s.id} />
          <span>{s.name}: <strong>{s.retired}</strong> retired</span>
          {confirmRestore === s.id ? (
            <>
              <input type="hidden" name="confirm" value="yes" />
              <button type="submit" className="btn btn-small" disabled={restoring}>Yes, restore all {s.retired}</button>
              <button type="button" className="btn btn-small btn-ghost" onClick={() => setConfirmRestore(null)}>Cancel</button>
            </>
          ) : (
            // A different key from the confirm button: React must not turn this click into a submit of the new button.
            <button key="ask" type="button" className="btn btn-small btn-ghost" disabled={restoring} onClick={() => setConfirmRestore(s.id)}>
              {restoring ? "Restoring…" : "Restore all"}
            </button>
          )}
        </form>
      ))}
    </details>
  );
}
