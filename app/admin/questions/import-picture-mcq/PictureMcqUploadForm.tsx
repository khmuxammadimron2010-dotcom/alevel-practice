"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { PictureMcqImportState } from "@/lib/picture-mcq-types";

export function PictureMcqUploadForm({ subjects }: { subjects: { id: number; name: string }[] }) {
  const [state, setState] = useState<PictureMcqImportState>({});
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    // Which button was pressed: "Check the file" (nothing is saved) or "Import".
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const data = new FormData(form);
    data.set("mode", submitter?.value === "import" ? "import" : "check");
    setPending(true);
    setState({});
    try {
      const res = await fetch("/admin/questions/import-picture-mcq/upload", { method: "POST", body: data });
      if (!res.ok && !res.headers.get("content-type")?.includes("application/json")) {
        setState({ fatal: "Upload failed. Please try again." });
        return;
      }
      setState((await res.json()) as PictureMcqImportState);
    } catch {
      setState({ fatal: "Could not upload the file. Check your connection and try again." });
    } finally {
      setPending(false);
    }
  }

  return (
    <div>
      <form onSubmit={onSubmit} className="inline-form">
        <select name="subject_id" required defaultValue="" aria-label="Subject">
          <option value="" disabled>Choose a subject…</option>
          {subjects.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
        <input type="file" name="file" accept=".json,application/json" required />
        <button type="submit" name="mode" value="check" className="btn btn-ghost" disabled={pending}>Check the file</button>
        <button type="submit" name="mode" value="import" className="btn" disabled={pending}>Import</button>
      </form>
      {pending && <p className="muted">Checking the questions and pictures. This can take a minute, please keep this page open.</p>}

      {state.fatal && <p className="error" role="alert">{state.fatal}</p>}

      {state.errors && (
        <div role="alert">
          <p className="error">Nothing was imported. The file has {state.errors.length} problem{state.errors.length === 1 ? "" : "s"}:</p>
          <ul>
            {state.errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      {state.summary && (
        <div className="success" role="status">
          {state.summary.checkOnly ? (
            <>
              <b>The file is fine. Nothing was saved yet.</b> Importing into {state.summary.subject} would add {state.summary.created} new and update{" "}
              {state.summary.updated} existing question{state.summary.updated === 1 ? "" : "s"} ({state.summary.total} in all
              {state.summary.newTopics > 0 && `, ${state.summary.newTopics} new topic${state.summary.newTopics === 1 ? "" : "s"}`}). Correct letters in the file: A{" "}
              {state.summary.letters.A}, B {state.summary.letters.B}, C {state.summary.letters.C}, D {state.summary.letters.D}. Press Import to save them.
            </>
          ) : (
            <>
              <b>Import complete</b> into {state.summary.subject}: {state.summary.total} questions — {state.summary.created} new, {state.summary.updated} updated
              {state.summary.newTopics > 0 && `, ${state.summary.newTopics} new topic${state.summary.newTopics === 1 ? "" : "s"}`}.
            </>
          )}
          <table className="table">
            <thead><tr><th>Topic</th><th>Level</th><th>Questions</th></tr></thead>
            <tbody>
              {state.summary.perTopic.map((t) => (
                <tr key={`${t.topic}-${t.level}`}><td>{t.topic}</td><td>{t.level}</td><td>{t.count}</td></tr>
              ))}
            </tbody>
          </table>
          {!state.summary.checkOnly && <Link href="/admin/questions">See the questions →</Link>}
        </div>
      )}
    </div>
  );
}
