// The shape of an AI suggestion, shared by the server code and the teacher's button. Types only (client-safe, no imports).
export type Suggestion = { mark: number; maxMarks: number; feedback: string; points: string[]; needsReview: boolean; reason: string | null };
export type SuggestResult = { ok: true; suggestion: Suggestion } | { ok: false; error: string };
