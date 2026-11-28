// Types for lib.mjs (so the TypeScript tests can import it).
export const LOAD_EMAIL_DOMAIN: string;
export const LOAD_CLASS: string;
export const LOAD_SUBJECT: string;
export const LOAD_TOPIC: string;
export const DEFAULT_PASSWORD: string;
export function emailFor(n: number): string;
export function makePasswordHash(password: string): string;
export function checkDatabaseIsThrowaway(
  connectionString: string | undefined,
  env?: Record<string, string | undefined>,
): { ok: boolean; host: string; reason: string };

/** Anything with query(text, params) => { rows }: a pg Client, or PGlite in the tests. */
export interface Queryable {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query(text: string, params?: any[]): Promise<{ rows: any[] }>;
}

export function seedLoadTest(
  db: Queryable,
  options?: { students?: number; password?: string },
): Promise<{ classId: number; subjectId: number; topicId: number; questions: number; studentsAdded: number; studentsTotal: number }>;

export function removeLoadTest(db: Queryable): Promise<{ studentsRemoved: number; subjectRemoved: boolean; classRemoved: boolean }>;
