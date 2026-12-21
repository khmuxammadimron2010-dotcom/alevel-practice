import { checkPasswordStrength } from "./password";
// Values are read lazily (getters) so `next build` works without a database.

function required(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`Missing required environment variable ${name}. See .env.example.`);
  }
  return value.trim();
}

/** The spending limit used when AI_DAILY_TOKEN_CAP is unset, empty or invalid (input + output tokens per UTC day). */
export const DEFAULT_AI_DAILY_TOKEN_CAP = 2_000_000;

export type DailyCapSetting = {
  cap: number | null; // null = explicitly no limit
  kind: "default" | "explicit" | "unlimited" | "invalid";
};

/**
 * Turn the raw AI_DAILY_TOKEN_CAP text into a cap. Pure, never throws.
 *   unset / empty         -> the safe default (so a forgotten variable cannot mean unlimited spending)
 *   0, "none", "unlimited" -> NO limit, but only because someone asked for it explicitly
 *   a whole number >= 1   -> that cap
 *   anything else (negative, text, 0.5 ...) -> the default again, and a warning at startup
 */
export function parseDailyTokenCap(raw: string | undefined | null): DailyCapSetting {
  const text = (raw ?? "").trim().toLowerCase();
  if (text === "") return { cap: DEFAULT_AI_DAILY_TOKEN_CAP, kind: "default" };
  if (text === "0" || text === "none" || text === "unlimited") return { cap: null, kind: "unlimited" };
  const number = Number(text);
  if (Number.isFinite(number) && Math.floor(number) >= 1) return { cap: Math.floor(number), kind: "explicit" };
  return { cap: DEFAULT_AI_DAILY_TOKEN_CAP, kind: "invalid" };
}

let dailyCapNoticeShown = false;

/** Logs ONE line at startup when the default cap is in use, the value is invalid, or the limit is switched off. */
export function logDailyTokenCapNotice(): void {
  if (dailyCapNoticeShown) return;
  const { cap, kind } = parseDailyTokenCap(process.env.AI_DAILY_TOKEN_CAP);
  if (kind === "explicit") return; // the person chose a number: nothing to say
  dailyCapNoticeShown = true;
  const how = "Set AI_DAILY_TOKEN_CAP to a number to change it (0 or \"none\" = no limit).";
  if (kind === "default") {
    console.warn(`[marking] AI_DAILY_TOKEN_CAP is not set: using the default cap of ${cap} tokens per UTC day. ${how}`);
  } else if (kind === "invalid") {
    console.warn(`[marking] AI_DAILY_TOKEN_CAP is not a valid whole number: using the default cap of ${cap} tokens per UTC day. ${how}`);
  } else {
    console.warn("[marking] AI_DAILY_TOKEN_CAP says NO limit: the AI can spend without a daily cap. Set a number to add one.");
  }
}

/** Test helper: lets a test see the startup notice again. */
export function resetDailyTokenCapNoticeForTests(): void {
  dailyCapNoticeShown = false;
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
    const code = required("STUDENT_ACCESS_CODE");
    if (code.length < 8) {
      throw new Error("STUDENT_ACCESS_CODE must be at least 8 characters long.");
    }
    return code;
  },
  get adminEmail() {
    return required("ADMIN_EMAIL").toLowerCase();
  },
  // The admin's display name (shown in the header before "Log out"). Optional: default "Teacher". If it is set, the server
  // also renames an EXISTING admin account to it at start-up (name only: never the email, password or anything else).
  get adminName(): string {
    const name = (process.env.ADMIN_NAME ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
    return name || "Teacher";
  },
  get adminNameIsSet(): boolean {
    return (process.env.ADMIN_NAME ?? "").trim() !== "";
  },
  get adminPassword() {
    const password = required("ADMIN_PASSWORD");
    const problem = checkPasswordStrength(password, { minLength: 10 });
    if (problem) {
      throw new Error(`ADMIN_PASSWORD is too weak: ${problem}`);
    }
    return password;
  },
  // --- AI marking (phase 4). All optional: without a key the site works and answers wait in the queue.
  get anthropicApiKey(): string | null {
    const key = process.env.ANTHROPIC_API_KEY?.trim();
    return key ? key : null;
  },
  get markingModel() {
    return process.env.MARKING_MODEL?.trim() || "claude-sonnet-5-5";
  },
  /**
   * Optional stronger model: answers the normal model flagged (needs_review) are marked once more by it.
   * null when unset, or when it is the same as MARKING_MODEL (a second pass by the same model would be pointless).
   */
  get markingEscalationModel(): string | null {
    const model = process.env.MARKING_ESCALATION_MODEL?.trim();
    return model && model !== this.markingModel ? model : null;
  },
  /** Stop calling the AI for the rest of the day after this many tokens. Default 2,000,000; null only when explicitly "0" / "none" / "unlimited". */
  get aiDailyTokenCap(): number | null {
    return parseDailyTokenCap(process.env.AI_DAILY_TOKEN_CAP).cap;
  },
  /** RUN_WORKER=0 turns the background marking worker off (e.g. on a second server). */
  get runWorker() {
    return process.env.RUN_WORKER !== "0";
  },
  get dbPoolMax() {
    return Number(process.env.DB_POOL_MAX) || 10;
  },
  get databaseSsl() {
    return process.env.DATABASE_SSL === "1";
  },
  // --- Google sign-in. All optional: unless the client id, the secret AND APP_URL are set, the "Continue with Google"
  // button is hidden and email + password keeps working.
  get googleClientId(): string | null {
    return process.env.GOOGLE_CLIENT_ID?.trim() || null;
  },
  get googleClientSecret(): string | null {
    return process.env.GOOGLE_CLIENT_SECRET?.trim() || null;
  },
  /** The site's base address, no trailing slash (for example http://localhost:3000). Used to build the redirect address. */
  get appUrl(): string | null {
    const value = process.env.APP_URL?.trim().replace(/\/+$/, "");
    if (!value) return null;
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:" ? url.origin + url.pathname.replace(/\/+$/, "") : null;
    } catch {
      return null;
    }
  },
  // --- Email sending (teacher email verification). Optional: without both values no email is sent and the Hakimov's
  // "email NOT verified" warning on /admin/teachers stays as the only check.
  get resendApiKey(): string | null {
    return process.env.RESEND_API_KEY?.trim() || null;
  },
  /** The sender, for example "Dombit <noreply@yourdomain.com>" (Resend's test sender is "onboarding@resend.dev"). */
  get mailFrom(): string | null {
    return process.env.MAIL_FROM?.trim() || null;
  },
  get mailEnabled(): boolean {
    return Boolean(this.resendApiKey && this.mailFrom && this.appUrl);
  },
  /** Only these email domains may sign in with Google (comma separated, lower case). Empty = any Google account. */
  get googleAllowedDomains(): string[] {
    return (process.env.GOOGLE_ALLOWED_DOMAINS ?? "")
      .split(",")
      .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
      .filter(Boolean);
  },
  get googleEnabled(): boolean {
    return Boolean(this.googleClientId && this.googleClientSecret && this.appUrl);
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
  logDailyTokenCapNotice(); // never throws: a bad AI_DAILY_TOKEN_CAP only means the default is used
}
