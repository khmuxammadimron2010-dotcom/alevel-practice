"use client";
// How the log-in / register form tells the next page "this person has just arrived": a flag in this browser tab only.
// It holds no name and no secret, and it is used up the first time it is read.
const KEY = "dis-arrived";

export function markArrival(kind: "back" | "new"): void {
  try {
    sessionStorage.setItem(KEY, kind);
  } catch {
    // storage is blocked: no welcome, nothing else changes
  }
}

export function takeArrival(): "back" | "new" | null {
  try {
    const kind = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return kind === "back" || kind === "new" ? kind : null;
  } catch {
    return null;
  }
}
