// Types for db-copy.mjs (so the TypeScript tests can import it).
export const DUMP_FORMAT: string;
export const CONTENT_TABLES: string[];
export const ALL_TABLES: string[];

/** Anything with query(text, params) => { rows }: a pg Client, or PGlite in the tests. */
export interface Queryable {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query(text: string, params?: any[]): Promise<{ rows: any[] }>;
}

export interface Dump {
  format: string;
  createdAt: string;
  tables: Record<string, Record<string, unknown>[]>;
}

export function exportTables(db: Queryable, tables: string[]): Promise<Dump>;
export function importDump(db: Queryable, dump: unknown): Promise<Record<string, number>>;
export function summarize(dump: Pick<Dump, "tables">): Record<string, number>;
