// All configuration comes from environment variables. Nothing secret is in the code.
// Values are read lazily (getters) so `next build` works without a database.

function required(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`Missing required environment variable ${name}. See .env.example.`);
  }
  return value.trim();
}

export const env = {
  get databaseUrl() {
    return required("DATABASE_URL");
  },
  get sessionSecret() {
    const secret = required("SESSION_SECRET");
    if (secret.length < 32) {
      throw new Error("SESSION_SECRET must be at least 32 characters long.");
    }
    return secret;
  },
  get studentAccessCode() {
    return required("STUDENT_ACCESS_CODE");
  },
  get adminEmail() {
    return required("ADMIN_EMAIL").toLowerCase();
  },
  get adminPassword() {
    return required("ADMIN_PASSWORD");
  },
  get dbPoolMax() {
    return Number(process.env.DB_POOL_MAX) || 10;
  },
  get databaseSsl() {
    return process.env.DATABASE_SSL === "1";
  },
  // Session cookie is "Secure" (https only) in production unless COOKIE_SECURE=0.
  get cookieSecure() {
    if (process.env.COOKIE_SECURE === "0") return false;
    if (process.env.COOKIE_SECURE === "1") return true;
    return process.env.NODE_ENV === "production";
  },
};

/**
 * Called once at server start. Fails fast and lists EVERY missing/invalid
 * variable at once, so a bad Railway setup is obvious in the deploy logs.
 */
export function checkEnv(): void {
  const problems: string[] = [];
  const read: Array<[string, () => unknown]> = [
    ["DATABASE_URL", () => env.databaseUrl],
    ["SESSION_SECRET", () => env.sessionSecret],
    ["STUDENT_ACCESS_CODE", () => env.studentAccessCode],
    ["ADMIN_EMAIL", () => env.adminEmail],
    ["ADMIN_PASSWORD", () => env.adminPassword],
  ];
  for (const [name, get] of read) {
    try {
      get();
    } catch (err) {
      problems.push(`  - ${name}: ${(err as Error).message}`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Bad environment configuration:\n${problems.join("\n")}`);
  }
}
