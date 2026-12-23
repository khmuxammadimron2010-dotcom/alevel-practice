// The wording of a question, with real tables where the text has "| a | b |" lines (lib/question-text.ts).
// Works on the server and in the browser. Only React text: the wording is never treated as HTML.
import { splitTables } from "@/lib/question-text";

/** `inline`: the wording follows a part label on the same line, so without a table it is a <span>. */
export function QuestionText({ text, className = "q-text", inline = false }: { text: string; className?: string; inline?: boolean }) {
  const blocks = splitTables(text);
  // No table: exactly the paragraph it always was.
  if (blocks.every((b) => b.kind === "text")) return inline ? <span className={className}>{text}</span> : <p className={className}>{text}</p>;
  return (
    <div className={className}>
      {blocks.map((block, k) =>
        block.kind === "text" ? (
          <p key={k}>{block.text}</p>
        ) : (
          <div className="q-table-wrap" key={k}>
            <table className="q-table">
              {block.head && (
                <thead>
                  <tr>{block.head.map((cell, c) => <th key={c} scope="col">{cell}</th>)}</tr>
                </thead>
              )}
              <tbody>
                {block.rows.map((row, r) => (
                  <tr key={r}>{row.map((cell, c) => <td key={c}>{cell}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        ),
      )}
    </div>
  );
}
