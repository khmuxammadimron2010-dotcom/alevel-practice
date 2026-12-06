"use client";
// The Hakimov's "Assign questions" box (app/admin/questions/page.tsx shows it to the Hakimov only). It never touches the database:
// it calls assignQuestionsAction, which checks on the server that the caller is the Hakimov. Two steps: "Check how many" shows
// the number that WOULD change; only the second button ("Yes, give them") makes the change, and then the real number is reported.
import { startTransition, useActionState, useState } from "react";
import { assignQuestionsAction, type AssignState } from "@/app/actions/question-owners";

const initial: AssignState = {};

type Props = {
  teachers: { id: number; name: string }[];
  /** The list's current filters as plain text values, sent along so "the current filtered list" means what is on screen. */
  filters: { subject: string; topic: string; level: string; type: string; q: string; owner: string; retired: string };
  filterText: string; // e.g. "Physics / Motion, AS" ("" = no filter)
  filteredTotal: number;
};

const SCOPE_TEXT = { all: "all questions", unowned: "the questions that have no owner", filtered: "the questions in the current filtered list" } as const;

export function AssignBox({ teachers, filters, filterText, filteredTotal }: Props) {
  const [state, formAction, pending] = useActionState(assignQuestionsAction, initial);
  // The form is submitted with onSubmit + startTransition (below), NOT through the form's own `action` prop: React empties a form
  // that uses that prop after every action, which wiped the chosen teacher between the "check" step and the "confirm" step. Calling the
  // action ourselves leaves the form exactly as the Hakimov filled it. The choices are also kept in state.
  const [teacherId, setTeacherId] = useState("");
  const [scope, setScope] = useState<"unowned" | "all" | "filtered">("unowned");
  // A preview is only valid for the exact teacher and scope it was made for; change either and it disappears.
  const preview = state.preview && String(state.preview.teacherId) === teacherId && state.preview.scope === scope ? state.preview : null;

  return (
    <details className="scheme-box" open={Boolean(state.preview || state.done || state.error)}>
      <summary>Assign questions to a teacher (Hakimov only)</summary>
      {teachers.length === 0 ? (
        <p className="muted">There are no approved teachers yet. Approve a teacher on the Teachers page first.</p>
      ) : (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault(); // the browser has already checked the required fields at this point
            const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null; // which button: check or confirm
            const data = new FormData(event.currentTarget, submitter);
            startTransition(() => formAction(data));
          }}
        >
          {state.error && <p className="error" role="alert">{state.error}</p>}
          {state.done && <p className="success" role="status">{state.done}</p>}

          <label>
            Give the questions to
            <select name="teacher_id" required value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
              <option value="" disabled>Choose an approved teacher</option>
              {teachers.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </label>

          <fieldset className="choices">
            <legend>Which questions?</legend>
            <label className="choice"><input type="radio" name="scope" value="unowned" checked={scope === "unowned"} onChange={() => setScope("unowned")} /> Only questions with no owner</label>
            <label className="choice"><input type="radio" name="scope" value="all" checked={scope === "all"} onChange={() => setScope("all")} /> All questions</label>
            <label className="choice">
              <input type="radio" name="scope" value="filtered" checked={scope === "filtered"} onChange={() => setScope("filtered")} /> Only the current filtered list ({filteredTotal} question{filteredTotal === 1 ? "" : "s"}
              {filterText ? `: ${filterText}` : ", no filter set"})
            </label>
          </fieldset>

          {/* the list's current filters travel with the form */}
          <input type="hidden" name="f_subject" value={filters.subject} />
          <input type="hidden" name="f_topic" value={filters.topic} />
          <input type="hidden" name="f_level" value={filters.level} />
          <input type="hidden" name="f_type" value={filters.type} />
          <input type="hidden" name="f_q" value={filters.q} />
          <input type="hidden" name="f_owner" value={filters.owner} />
          <input type="hidden" name="f_retired" value={filters.retired} />

          {preview ? (
            <div className="card">
              <p>
                <strong>{preview.count} question{preview.count === 1 ? "" : "s"}</strong> ({SCOPE_TEXT[preview.scope]}) will be given to{" "}
                <strong>{preview.teacher}</strong>. Students, marks and results are not affected.
              </p>
              <input type="hidden" name="expected" value={preview.count} />
              <input type="hidden" name="expected_teacher" value={preview.teacherId} />
              <input type="hidden" name="expected_scope" value={preview.scope} />
              <div className="row-actions">
                <button type="submit" name="step" value="apply" className="btn" disabled={pending}>{pending ? "Saving…" : "Yes, give them"}</button>
                <button type="submit" name="step" value="preview" className="btn btn-ghost" disabled={pending}>Check again</button>
              </div>
            </div>
          ) : (
            <button type="submit" name="step" value="preview" className="btn btn-small" disabled={pending}>{pending ? "Counting…" : "Check how many will change"}</button>
          )}
        </form>
      )}
    </details>
  );
}
