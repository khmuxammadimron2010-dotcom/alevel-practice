"use client";
// The typed questions, each beside its photo. Corrections are kept here until "Use", so the button for the whole page sends them too.
import { useActionState, useState } from "react";
import { acceptDraftsAction, type Draft, type DraftState } from "@/app/actions/photo-drafts";
import { QuestionText } from "@/components/QuestionText";
import { SmallButton } from "./SmallButton";

type Item = Omit<Draft, "diagram"> & { diagram: string | null }; // the cut-out picture as a data: address
type Edit = { text?: string; points?: string; options?: string[] };

export function DraftList({ drafts }: { drafts: Item[] }) {
  const [edits, setEdits] = useState<Record<number, Edit>>({});
  const [state, formAction, pending] = useActionState<DraftState, FormData>(acceptDraftsAction, {});

  // What stands on the screen for one question.
  const pick = (d: Item) => {
    const e = edits[d.id] ?? {};
    return {
      id: d.id, stamp: d.stamp, text: e.text ?? d.text, options: e.options ?? d.options,
      points: e.points === undefined ? d.points : e.points.split("\n").map((p) => p.trim()).filter((p) => p !== ""),
    };
  };
  const useButton = (items: Item[], label: string) => (
    <form action={formAction}>
      <input type="hidden" name="picks" value={JSON.stringify(items.map(pick))} />
      <button type="submit" className="btn" disabled={pending}>{pending ? "Saving…" : label}</button>
    </form>
  );
  const messages = (
    <>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.done && <p className="success" role="status">{state.done}</p>}
    </>
  );

  if (drafts.length === 0) return <div className="card section">{messages}<p className="muted">No texts are waiting.</p></div>;
  return (
    <>
      {messages}
      {drafts.map((d) => {
        const now = pick(d);
        const change = (edit: Edit) => setEdits((all) => ({ ...all, [d.id]: { ...all[d.id], ...edit } }));
        const { imageUrl, diagram } = d;
        return (
          <section className="card section" key={d.id}>
            <p className="muted">{d.topic} · {d.level} · {d.maxMarks} mark{d.maxMarks === 1 ? "" : "s"}</p>
            {d.warnings.map((w) => <p className="notice-amber" key={w}>{w}</p>)}
            <div className="ph-pair">
              <div>
                <h3>Photo</h3>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <a href={imageUrl} target="_blank" rel="noreferrer"><img src={imageUrl} alt="The photo question" className="q-image" loading="lazy" /></a>
              </div>
              <div>
                <h3>Text</h3>
                {diagram && (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={diagram} alt="The drawing cut out of the photo" className="q-image" />
                    <div className="toolbar">
                      <SmallButton id={d.id} what="bigger" label="Cut a bigger piece" />
                      <SmallButton id={d.id} what="remove" label="No picture" />
                    </div>
                  </>
                )}
                <QuestionText text={now.text} />
                {now.options && (
                  <ol className="ph-options" type="A">
                    {now.options.map((o, i) => <li key={i}>{o} {i === d.correct && <b>✓ right answer</b>}</li>)}
                  </ol>
                )}
              </div>
            </div>

            <details className="scheme-box">
              <summary>Correct the text</summary>
              <div className="form">
                <label>Question<textarea rows={12} value={now.text} onChange={(e) => change({ text: e.target.value })} /></label>
                {now.options?.map((o, i) => (
                  <label key={i}>Choice {"ABCD"[i]}<input type="text" value={o} onChange={(e) => change({ options: now.options!.map((x, k) => (k === i ? e.target.value : x)) })} /></label>
                ))}
              </div>
            </details>
            {d.points && (
              <details className="scheme-box">
                <summary>Marking scheme</summary>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {d.hasScheme && <img src={`/admin/questions/${d.id}/scheme-image`} alt="The official mark scheme" className="q-image" loading="lazy" />}
                <div className="form">
                  <label>Typed, one point per line<textarea rows={8} value={edits[d.id]?.points ?? d.points.join("\n")} onChange={(e) => change({ points: e.target.value })} /></label>
                </div>
              </details>
            )}

            <div className="toolbar">
              {useButton([d], "Use this text")}
              <SmallButton id={d.id} what="again" label="Read again" />
              <SmallButton id={d.id} what="keep" label="Keep the photo" />
            </div>
          </section>
        );
      })}
      {drafts.length > 1 && (
        <div className="card section">
          <p>Looked at all {drafts.length} questions on this page?</p>
          {messages}
          {useButton(drafts, `Use all ${drafts.length} texts`)}
        </div>
      )}
    </>
  );
}
