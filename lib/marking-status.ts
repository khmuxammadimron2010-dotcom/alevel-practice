// What the background marking worker is doing right now (kept in memory, shared by the whole server).
// It lives OUTSIDE lib/marking/ on purpose: the health check may read it, and only the marking
// code is allowed near the marking scheme. It contains no scheme and no student data.

export type MarkingMode =
  | "off" // not started (RUN_WORKER=0, or no ANTHROPIC_API_KEY)
  | "idle" // running, nothing to mark
  | "working" // marking an attempt right now
  | "paused" // waiting (rate limit, network trouble, or the daily token cap)
  | "stopped"; // stopped because something needs fixing (e.g. the API key is invalid)

export type MarkingState = {
  mode: MarkingMode;
  reason: string | null; // why it is off / paused / stopped (for the server log)
  pausedUntil: number; // ms timestamp; 0 = not paused
};

// globalThis: in development Next may load this file more than once; one shared state is what we want.
const holder = globalThis as unknown as { __markingState?: MarkingState };

export function getMarkingState(): MarkingState {
  return (holder.__markingState ??= { mode: "off", reason: null, pausedUntil: 0 });
}

export function setMarkingState(patch: Partial<MarkingState>): void {
  Object.assign(getMarkingState(), patch);
}
