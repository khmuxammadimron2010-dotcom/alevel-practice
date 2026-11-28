// Small SQL helpers shared by the admin queries.

/**
 * Turn what the admin typed into an ILIKE "contains" pattern. LIKE wildcards in the
 * text are escaped, so searching for "50%" looks for a literal 50%.
 */
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// Kept here so existing admin imports keep working; the code now lives in lib/pg-errors.ts
// (student code must not import from lib/admin).
export { isUniqueViolation } from "../pg-errors";
