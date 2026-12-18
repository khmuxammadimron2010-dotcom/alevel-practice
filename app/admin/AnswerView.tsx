// How one answer is shown to STAFF: the question text, the student's entries and the official answer key.
// Shared by the attempt page (/admin/attempts/[id]) and the check page (/admin/check/[attemptId]).
// Pure display: it loads nothing and imports no database or admin code. Everything arrives as props from a page that has
// already checked who is calling. Never import it from student-side code (a test checks who imports it).
import { letterOf, parseFillAnswer, parseMatchAnswer, splitBlankText } from "@/lib/question-answer";
import { findQuestionParts, parsePartAnswers } from "@/lib/question-parts";

export type StaffAnswer = {
  questionId: number;
  type: "long" | "short" | "mcq" | "fill_blank" | "match" | "pic_mcq";
  text: string;
  options: string[] | null;
  items: string[] | null;
  blankCount: number | null;
  maxMarks: number;
  answer: string;
  scheme: {
    points: string[] | null;
    correctOption: string | null;
    acceptedAnswers: string[] | null;
    hasImage: boolean;
    blanks: { accepted: string[]; marks: number }[] | null;
    pairs: { option: number; marks: number }[] | null;
  };
};

/** Is a fill_blank entry one of the accepted alternatives? (The page passes the same comparison the code marker uses.) */
export type BlankIsRight = (entry: string, accepted: string[]) => boolean;

/** The student's entries for a fill_blank / match answer, with the official answer beside each (teacher only). */
export function StructuredAnswer({ a, blankIsRight }: { a: StaffAnswer; blankIsRight: BlankIsRight }) {
  if (a.type === "fill_blank") {
    const given = parseFillAnswer(a.answer, a.blankCount ?? a.scheme.blanks?.length ?? 0);
    return (
      <ol className="qt-entries qt-teacher">
        {given.map((value, i) => {
          const blank = a.scheme.blanks?.[i];
          const right = blank ? blankIsRight(value, blank.accepted) : null;
          return (
            <li key={i}>
              <span className={right === null ? "" : right ? "result-good" : "result-bad"}>
                {right === null ? "" : right ? "✓ " : "✗ "}
                {value.trim() === "" ? "(left empty)" : value}
              </span>
              {blank && (
                <span className="muted">
                  {" "}— accepted: {blank.accepted.map((x) => `"${x}"`).join(", ")} ({blank.marks} mark{blank.marks === 1 ? "" : "s"})
                </span>
              )}
            </li>
          );
        })}
      </ol>
    );
  }
  const given = parseMatchAnswer(a.answer, a.items?.length ?? a.scheme.pairs?.length ?? 0);
  const choiceText = (n: number | null) => (n === null || n >= (a.options?.length ?? 0) ? "no answer" : `${letterOf(n)}. ${a.options?.[n] ?? ""}`);
  return (
    <ol className="qt-entries qt-teacher">
      {given.map((choice, i) => {
        const pair = a.scheme.pairs?.[i];
        const right = pair ? choice === pair.option : null;
        return (
          <li key={i}>
            <span className={right === null ? "" : right ? "result-good" : "result-bad"}>
              {right === null ? "" : right ? "✓ " : "✗ "}
              Item {i + 1}{a.items?.[i] ? ` (${a.items[i]})` : ""} → {choiceText(choice)}
            </span>
            {pair && (
              <span className="muted">
                {" "}— correct: {choiceText(pair.option)} ({pair.marks} mark{pair.marks === 1 ? "" : "s"})
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** A written answer: part by part for a multi-part question, otherwise (or if it is not in that format) as it is. */
export function WrittenAnswer({ a }: { a: StaffAnswer }) {
  const layout = a.type === "long" ? findQuestionParts(a.text, a.maxMarks) : null;
  const values = layout ? parsePartAnswers(a.answer, layout.parts.map((p) => p.label)) : null;
  if (!layout || !values) return <p className="your-answer">{a.answer}</p>;
  return (
    <ul className="qt-entries">
      {layout.parts.map((part, i) => (
        <li key={part.label}>
          <strong>{part.label}</strong> <span className="muted">[{part.marks}]</span>
          <p className="your-answer">{values[i].trim() === "" ? "(left empty)" : values[i]}</p>
        </li>
      ))}
    </ul>
  );
}

/** The question text for the teacher: a fill_blank text shows its blanks as (1) ______ instead of {{1}}. */
export function teacherQuestionText(a: StaffAnswer): string {
  if (a.type !== "fill_blank") return a.text;
  return splitBlankText(a.text, a.blankCount ?? 0)
    .map((part) => (part.kind === "text" ? part.text : `(${part.index + 1}) ______`))
    .join("");
}

/** The OFFICIAL marking scheme. Teacher only: shown on staff pages and nothing here reaches a student. */
export function Scheme({ a, open }: { a: StaffAnswer; open: boolean }) {
  const s = a.scheme;
  const hasPoints = (s.points?.length ?? 0) > 0;
  const hasAccepted = (s.acceptedAnswers?.length ?? 0) > 0;
  return (
    <details className="scheme-box" open={open}>
      <summary>Official marking scheme (teacher only)</summary>
      {hasPoints && (
        <ol>
          {s.points!.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ol>
      )}
      {s.hasImage && (
        // The picture comes from a staff-only route (requireStaff); students can never open it.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/admin/questions/${a.questionId}/scheme-image`} alt="Official mark scheme" className="q-image" loading="lazy" />
      )}
      {(a.type === "mcq" || a.type === "pic_mcq") && s.correctOption && <p>Correct option: <strong>{s.correctOption}</strong></p>}
      {a.type === "short" && hasAccepted && (
        <>
          <p>Accepted answers (case does not matter):</p>
          <ul>
            {s.acceptedAnswers!.map((x, i) => (
              <li key={i}><code>{x}</code></li>
            ))}
          </ul>
        </>
      )}
      {a.type === "fill_blank" && (s.blanks?.length ?? 0) > 0 && (
        <>
          <p>Accepted answers per blank (case and extra spaces do not matter):</p>
          <ol>
            {s.blanks!.map((b, i) => (
              <li key={i}>
                {b.accepted.map((x, k) => (
                  <span key={k}>{k > 0 && ", "}<code>{x}</code></span>
                ))}{" "}
                <span className="muted">({b.marks} mark{b.marks === 1 ? "" : "s"})</span>
              </li>
            ))}
          </ol>
        </>
      )}
      {a.type === "match" && (s.pairs?.length ?? 0) > 0 && (
        <>
          <p>Correct pairs:</p>
          <ol>
            {s.pairs!.map((p, i) => (
              <li key={i}>
                {a.items?.[i] ?? `Item ${i + 1}`} → <strong>{letterOf(p.option)}</strong>. {a.options?.[p.option] ?? ""}{" "}
                <span className="muted">({p.marks} mark{p.marks === 1 ? "" : "s"})</span>
              </li>
            ))}
          </ol>
        </>
      )}
      {!hasPoints && !s.hasImage && !((a.type === "mcq" || a.type === "pic_mcq") && s.correctOption) && !(a.type === "short" && hasAccepted) &&
        !(a.type === "fill_blank" && (s.blanks?.length ?? 0) > 0) && !(a.type === "match" && (s.pairs?.length ?? 0) > 0) && (
        <p className="muted">No marking scheme is stored for this question.</p>
      )}
    </details>
  );
}
