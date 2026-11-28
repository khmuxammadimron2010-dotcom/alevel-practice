// Deciding what to do when the AI call fails. The SDK's errors (and ours) are sorted into a few
// kinds, so the worker can behave sensibly for each one instead of treating every failure alike.
// Plain functions that look at `status` and `headers`, so they need no SDK object to be tested.

/** The AI answered, but not with a usable record_mark call. Worth one more try. */
export class InvalidAiOutputError extends Error {}

/** The AI declined to answer (its safety systems). Cannot be fixed by retrying. */
export class AiRefusalError extends Error {}

export type ErrorKind =
  | { kind: "fatal"; reason: string } // key invalid, model missing, billing problem: nothing will work. STOP and say so loudly
  | { kind: "rate_limited"; waitMs: number } // 429 / overloaded: wait as long as the API asks, then carry on
  | { kind: "transient"; reason: string } // network trouble, timeouts, 5xx: back off and retry
  | { kind: "bad_request"; reason: string } // the API rejected THIS request (e.g. picture problem)
  | { kind: "refused" }
  | { kind: "invalid_output" };

const DEFAULT_WAIT_MS = 30_000;
const MIN_WAIT_MS = 1_000;
const MAX_WAIT_MS = 10 * 60_000;

/** The retry-after header (in seconds) as milliseconds, kept within sensible limits. */
function retryAfterMs(headers: unknown): number {
  let value: string | null | undefined;
  if (headers && typeof (headers as { get?: unknown }).get === "function") value = (headers as Headers).get("retry-after");
  else if (headers && typeof headers === "object") value = (headers as Record<string, string | undefined>)["retry-after"];
  const seconds = value ? Number(value) : NaN;
  const ms = Number.isFinite(seconds) ? seconds * 1000 : DEFAULT_WAIT_MS;
  return Math.min(Math.max(ms, MIN_WAIT_MS), MAX_WAIT_MS);
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

export function classifyError(err: unknown): ErrorKind {
  if (err instanceof AiRefusalError) return { kind: "refused" };
  if (err instanceof InvalidAiOutputError) return { kind: "invalid_output" };

  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status !== "number") {
    // No HTTP status: the request never got an answer (network down, DNS, timeout...).
    return { kind: "transient", reason: messageOf(err) };
  }
  const headers = (err as { headers?: unknown }).headers;

  if (status === 401 || status === 403) return { kind: "fatal", reason: `the Anthropic API key was rejected (HTTP ${status})` };
  if (status === 404) return { kind: "fatal", reason: "the AI model was not found (check MARKING_MODEL and MARKING_ESCALATION_MODEL)" };
  if (status === 429 || status === 529) return { kind: "rate_limited", waitMs: retryAfterMs(headers) };
  if (status === 408 || status === 409 || status >= 500) return { kind: "transient", reason: `HTTP ${status}: ${messageOf(err)}` };

  // Other 4xx: usually about this one request. But an account problem (no credit, disabled) also
  // arrives as a 400, and it would hit EVERY answer, so it must stop the worker instead.
  if (/credit balance|billing|organization (has been )?disabled|plan limit/i.test(messageOf(err))) {
    return { kind: "fatal", reason: `the Anthropic account has a problem: ${messageOf(err)}` };
  }
  return { kind: "bad_request", reason: `HTTP ${status}: ${messageOf(err)}` };
}

/** Back-off for repeated temporary failures: 5 s, 10 s, 20 s ... up to 5 minutes. */
export function backoffMs(consecutiveFailures: number): number {
  return Math.min(5_000 * 2 ** Math.max(consecutiveFailures - 1, 0), 5 * 60_000);
}
