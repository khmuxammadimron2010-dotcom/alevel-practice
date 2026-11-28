// Types for protocol.mjs (so the TypeScript tests can import it).
export type Question = { id: number; kind: "long" | "short" | "mcq" };

export function unescapeHtml(text: string): string;
export function hiddenInputs(html: string): [string, string][];
export function multipartBody(fields: [string, string][], boundary: string): string;
export function parseQuestions(html: string): Question[];
export function answerFor(question: Question, part: number, parts: number): string;
export function scriptSources(html: string): string[];
export function extractActionIds(scriptText: string): { saveAnswerAction?: string; finishAttemptAction?: string };
export function discoverActionIds(
  base: string,
  pageHtml: string,
  get: (path: string) => Promise<{ body: string }>,
): Promise<{ saveAnswerAction?: string; finishAttemptAction?: string }>;
