// A small CSV reader/writer (RFC 4180 style). No dependency needed.
//
// Handles what Excel / Google Sheets produce:
//   - quoted fields that contain commas, quotes ("" = one quote) and NEWLINES
//     (the marking scheme column uses one scheme point per line)
//   - Windows (\r\n), Unix (\n) and old Mac (\r) line endings
//   - a UTF-8 byte-order mark at the start of the file

export type CsvResult = { rows: string[][]; error?: string };

export function parseCsv(input: string): CsvResult {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'; // "" inside quotes = a literal quote
          i++;
        } else {
          inQuotes = false; // closing quote
        }
      } else {
        field += c; // anything else, including commas and newlines, is part of the field
      }
    } else if (c === '"' && field === "") {
      inQuotes = true; // a quote only OPENS a quoted field at the very start of a field
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++; // treat \r\n as one line break
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += c;
    }
  }

  if (inQuotes) {
    return { rows: [], error: 'The file ends inside a quoted field (an opening " has no closing ").' };
  }
  // The last line may have no line break after it.
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return { rows };
}

/** Turn rows into CSV text. Fields are quoted only when they need to be. */
export function toCsv(rows: string[][]): string {
  const escape = (value: string) =>
    /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  return rows.map((r) => r.map(escape).join(",")).join("\r\n") + "\r\n";
}
