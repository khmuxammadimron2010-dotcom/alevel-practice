// Parsing of the HTTP "Range" header for ONE byte range (what PDF viewers send). Pure, no imports.
//   bytes=a-b   bytes=a-   bytes=-n (the last n bytes)
// Several ranges, other units or nonsense are "invalid" (the route answers 416). No header = "none" (answer 200 with everything).
export type ParsedRange = { kind: "none" } | { kind: "invalid" } | { kind: "ok"; start: number; end: number };

export function parseRange(header: string | null | undefined, size: number): ParsedRange {
  if (header === null || header === undefined) return { kind: "none" };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "") || size <= 0) return { kind: "invalid" };
  if (match[1] === "") {
    // suffix: the last n bytes
    const n = Number(match[2]);
    if (!Number.isSafeInteger(n) || n <= 0) return { kind: "invalid" };
    return { kind: "ok", start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return { kind: "invalid" };
  return { kind: "ok", start, end };
}
