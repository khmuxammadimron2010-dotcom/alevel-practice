// Small helper for recognising Postgres errors. Shared by admin and student code.

/** True when a Postgres error means "a unique constraint / index was violated". */
export function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string }).code === "23505";
}
