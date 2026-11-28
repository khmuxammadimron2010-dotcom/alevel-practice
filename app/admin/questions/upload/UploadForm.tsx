"use client";
import Link from "next/link";
import { useActionState } from "react";
import { uploadQuestionsAction, type ImportState } from "@/app/actions/questions";

const initial: ImportState = {};

export function UploadForm({ subjects }: { subjects: { id: number; name: string }[] }) {
  const [state, formAction, pending] = useActionState(uploadQuestionsAction, initial);

  return (
    <div>
      <form action={formAction} className="inline-form">
        {/* The subject is picked BEFORE the file; the server checks it exists. */}
        <select name="subject_id" required defaultValue="" aria-label="Subject">
          <option value="" disabled>Choose a subject…</option>
          {subjects.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
        <input type="file" name="file" accept=".csv,text/csv" required />
        <button type="submit" className="btn" disabled={pending}>
          {pending ? "Importing…" : "Upload and import"}
        </button>
      </form>

      {state.fatal && <p className="error" role="alert">{state.fatal}</p>}

      {state.errors && (
        <div role="alert">
          <p className="error">
            Nothing was imported. Found {state.errorCount} problem{state.errorCount === 1 ? "" : "s"}
            {state.errorCount && state.errorCount > state.errors.length ? ` (showing the first ${state.errors.length})` : ""}.
            Fix them in your file and upload it again.
          </p>
          <table className="table">
            <thead><tr><th>Row</th><th>Problem</th></tr></thead>
            <tbody>
              {state.errors.map((e, i) => (
                <tr key={i}><td>{e.row}</td><td>{e.message}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {state.summary && (
        <div className="success" role="status">
          <b>Import complete</b> into {state.summary.subject}. {state.summary.rows} question{state.summary.rows === 1 ? "" : "s"} read:{" "}
          {state.summary.created} new, {state.summary.updated} updated.
          {state.summary.newTopics > 0 && ` ${state.summary.newTopics} new topic(s) created.`}{" "}
          <Link href="/admin/questions">See the questions →</Link>
        </div>
      )}
    </div>
  );
}
