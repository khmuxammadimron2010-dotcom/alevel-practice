// Runs once when the server boots (called from instrumentation.ts).
import { checkEnv, env } from "./env";
import { query } from "./db";
import { runMigrations } from "./migrate";
import { hashPassword } from "./password";
import { cleanupOldAttempts } from "./rate-limit";
import { schoolPhotoAvailable } from "./site-settings-server";

/** Create the admin account from ADMIN_EMAIL / ADMIN_PASSWORD if it doesn't exist yet. */
async function bootstrapAdmin(): Promise<void> {
  const email = env.adminEmail;
  const existing = await query("SELECT id FROM users WHERE email = $1", [email]);
  if (existing.length > 0) {
    // Never overwrite the password: a changed password stays changed. Only the display NAME follows ADMIN_NAME when it is set.
    if (env.adminNameIsSet) {
      await query("UPDATE users SET name = $1 WHERE email = $2 AND role = 'admin' AND name <> $1", [env.adminName, email]);
    }
    return;
  }

  if (env.adminPassword.length < 8) {
    throw new Error("ADMIN_PASSWORD must be at least 8 characters long.");
  }
  const hash = await hashPassword(env.adminPassword);
  // ON CONFLICT DO NOTHING: if two servers start together, only one insert wins.
  await query(
    `INSERT INTO users (email, name, password_hash, role)
     VALUES ($1, $3, $2, 'admin') ON CONFLICT (email) DO NOTHING`,
    [email, hash, env.adminName],
  );
  console.log(`[startup] created admin account ${email}`);
}

export async function startup(): Promise<void> {
  checkEnv(); // stop immediately, with a clear message, if configuration is missing
  await runMigrations();
  await bootstrapAdmin();
  await cleanupOldAttempts();
  // The "School photo" background needs public/backgrounds/dombit-school*.webp; if they are missing this logs one line
  // and the pages quietly use the plain background (lib/site-settings-server.ts).
  schoolPhotoAvailable();
  console.log("[startup] ready");
  // The background AI marking worker (does nothing if RUN_WORKER=0 or there is no ANTHROPIC_API_KEY).
  // Imported here, not at the top, so that building the site never loads the AI code.
  const { startMarkingWorker } = await import("./marking/worker");
  startMarkingWorker();
}
