// A tiny, client-safe copy of the Drive link check, used ONLY to show a hint while the teacher types.
// The real check is parseDriveFileId in lib/books.ts, which runs again on the server when the form is saved.
const ID = /^[A-Za-z0-9_-]{10,100}$/;

export function previewDriveFileId(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.hostname !== "drive.google.com" && url.hostname !== "docs.google.com") return null;
  const fromPath = /\/d\/([A-Za-z0-9_-]+)/.exec(url.pathname)?.[1];
  const candidate = fromPath ?? url.searchParams.get("id") ?? "";
  return ID.test(candidate) ? candidate : null;
}
