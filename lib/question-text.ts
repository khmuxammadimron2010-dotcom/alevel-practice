// Tables inside question text. A question is stored as plain text; lines that start and end with "|" are a table:
//     | Term  | Description |
//     |---|---|
//     | Pixel |             |
// PURE and safe for the browser: it only cuts the text into pieces. components/QuestionText.tsx draws them (React text, never HTML).

export type TextBlock = { kind: "text"; text: string } | { kind: "table"; head: string[] | null; rows: string[][] };

const isRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);
const cellsOf = (line: string) => line.trim().slice(1, -1).split("|").map((c) => c.trim());
const isRule = (cells: string[]) => cells.every((c) => /^:?-{3,}:?$/.test(c));

/** Cut a question text into normal text and tables, in order. Text without tables comes back as one unchanged piece. */
export function splitTables(text: string): TextBlock[] {
  const lines = text.split("\n");
  const blocks: TextBlock[] = [];
  let normal: string[] = [];
  const flush = () => {
    if (normal.join("").trim() !== "") blocks.push({ kind: "text", text: normal.join("\n") });
    normal = [];
  };
  for (let i = 0; i < lines.length; ) {
    let end = i;
    while (end < lines.length && isRow(lines[end])) end++;
    if (end - i < 2) {
      normal.push(lines[i++]); // one lonely "| x |" line is not a table
      continue;
    }
    flush();
    const rows = lines.slice(i, end).map(cellsOf);
    const hasHead = isRule(rows[1]);
    const body = rows.filter((r, k) => !(isRule(r) || (hasHead && k === 0)));
    const width = Math.max(...rows.map((r) => r.length)); // short rows get empty cells, so every row is complete
    const pad = (r: string[]) => [...r, ...Array<string>(width - r.length).fill("")];
    blocks.push({ kind: "table", head: hasHead ? pad(rows[0]) : null, rows: body.map(pad) });
    i = end;
  }
  flush();
  return blocks;
}
