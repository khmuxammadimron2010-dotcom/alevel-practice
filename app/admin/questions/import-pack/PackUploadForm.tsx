"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { PackImportState } from "@/app/actions/topical";

export function PackUploadForm({ subjects }: { subjects: { id: number; name: string }[] }) {
  const [state, setState] = useState<PackImportState>({});
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setState({});
    try {
      const res = await fetch("/admin/questions/import-pack/upload", {
        method: "POST",
        body: new FormData(e.currentTarget),
      });
      if (!res.ok && !res.headers.get("content-type")?.includes("application/json")) {
        setState({ fatal: "Upload failed. Please try again." });
        return;
      }
      setState((await res.json()) as PackImportState);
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
        <select name="level" defaultValue="AS" aria-label="Level">
          <option value="AS">AS level</option>
          <option value="A2">A2 level</option>
        </select>
        <input type="file" name="file" accept=".html,.htm,.json" required />
        <button type="submit" className="btn" disabled={pending}>
          {pending ? "Importing…" : "Upload and import"}
        </button>
      </form>
      {pending && <p className="muted">Importing the questions and pictures. This can take a minute, please keep this page open.</p>}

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
          <b>Import complete</b> into {state.summary.subject} ({state.summary.level}): {state.summary.total} questions —{" "}
          {state.summary.created} new, {state.summary.updated} updated
          {state.summary.newTopics > 0 && `, ${state.summary.newTopics} new topic${state.summary.newTopics === 1 ? "" : "s"}`}.
          <table className="table">
            <thead><tr><th>Topic</th><th>Questions</th></tr></thead>
            <tbody>
              {state.summary.perTopic.map((t) => (
                <tr key={t.topic}><td>{t.topic}</td><td>{t.count}</td></tr>
              ))}
            </tbody>
          </table>
          <Link href="/admin/questions">See the questions →</Link>
        </div>
      )}
    </div>
  );
}
