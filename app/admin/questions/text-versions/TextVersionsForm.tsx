"use client";
// Two steps, like the other Hakimov tools: "Check" changes nothing; "Yes, change N questions" sends the same file again with the number
// that was shown, and the server refuses if the number is no longer right.
import Link from "next/link";
import { useRef, useState } from "react";
import type { TextVersionState } from "./upload/route";

export function TextVersionsForm({ subjects }: { subjects: { id: number; name: string }[] }) {
  const form = useRef<HTMLFormElement>(null);
  const [state, setState] = useState<TextVersionState>({});
  const [busy, setBusy] = useState<"check" | "apply" | null>(null);

  async function send(step: "check" | "apply") {
    if (!form.current?.reportValidity()) return;
    const data = new FormData(form.current);
    data.set("step", step);
    data.set("expected", String(state.plan?.convertible ?? 0));
    setBusy(step);
    if (step === "check") setState({});
    try {
      const res = await fetch("/admin/questions/text-versions/upload", { method: "POST", body: data });
      const isJson = res.headers.get("content-type")?.includes("application/json");
      setState(isJson ? ((await res.json()) as TextVersionState) : { fatal: "Upload failed. Please try again." });
    } catch {
      setState({ fatal: "Could not upload the file. Check your connection, then press Check again." });
    } finally {
      setBusy(null);
    }
  }

  const { plan } = state;
  return (
    <div>
      {/* A new subject or file makes the old check worthless, so it disappears. */}
      <form ref={form} className="inline-form" onChange={() => setState({})} onSubmit={(e) => { e.preventDefault(); void send("check"); }}>
        <select name="subject_id" required defaultValue="" aria-label="Subject" disabled={busy !== null}>
          <option value="" disabled>Choose a subject…</option>
          {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <input type="file" name="file" accept=".json" required aria-label="Text pack file" disabled={busy !== null} />
        <button type="submit" className="btn" disabled={busy !== null}>{busy === "check" ? "Checking…" : "Check"}</button>
      </form>

      {state.fatal && <p className="error" role="alert">{state.fatal}</p>}
      {state.errors && (
        <div role="alert">
          <p className="error">Nothing was changed. The file has problems:</p>
          <ul>{state.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
        </div>
      )}

      {plan && (
        <div role="status">
          <p>In {plan.subject}:</p>
          <ul>
            <li><b>{plan.convertible}</b> picture questions will become text ({plan.withPicture} of them keep a diagram on top).</li>
            <li><b>{plan.left.length}</b> picture questions stay as they are.</li>
          </ul>
          {plan.convertible > 0 && (
            <button type="button" className="btn" disabled={busy !== null} onClick={() => void send("apply")}>
              {busy === "apply" ? "Changing… keep this page open" : `Yes, change ${plan.convertible} questions to text`}
            </button>
          )}
          {plan.left.length > 0 && (
            <details className="scheme-box">
              <summary>Which ones stay as pictures, and why</summary>
              <ul>{plan.left.map((q, i) => <li key={i}>{q.topic}: {q.source} ({q.reason})</li>)}</ul>
            </details>
          )}
        </div>
      )}

      {state.done !== undefined && (
        <p className="success" role="status">
          Done. {state.done} questions are text now. <Link href="/admin/questions">See the questions →</Link>
        </p>
      )}
    </div>
  );
}
