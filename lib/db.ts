// One shared Postgres connection pool per server process.
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { env } from "./env";

// A database host name often has several IP addresses. Node tries them one after another and by default
// gives up on each after only 500 ms. If the first network packet is lost it is sent again after 1 second,
// so 500 ms abandons addresses that would have worked. Give each one 2.5 seconds.
// (This is a setting for the whole Node process; it only matters when an address is slow to answer.)
setDefaultAutoSelectFamilyAttemptTimeout(2_500);

/** How long ONE attempt to open a connection may take (network + encryption + password check). */
const CONNECT_TIMEOUT_MS = 8_000;
/** Pauses before the 2nd and 3rd attempt. Worst case: 3 attempts, about 25 seconds, then the error. */
const RETRY_PAUSES_MS = [300, 1_000];

// Kept on globalThis so dev-mode hot reloads don't open a new pool every time.
const globalForPool = globalThis as unknown as { __pgPool?: Pool };

export function getPool(): Pool {
  if (!globalForPool.__pgPool) {
    const pool = new Pool({
      connectionString: env.databaseUrl,
      // Small pool: pages do 1-3 quick indexed queries, so 10 connections is
      // plenty for hundreds of students and stays far below Postgres' limit.
      max: env.dbPoolMax,
      // Opening a connection to a far database takes several network round trips (often more than a second),
      // so keep them. "min" means the pool itself never closes its last two connections (it does not open
      // them in advance, and the database may still close them). Any extra ones stay for 10 quiet minutes.
      min: Math.min(2, env.dbPoolMax),
      idleTimeoutMillis: 10 * 60_000,
      // TCP keep-alive stops routers / the database's proxy from silently dropping an idle connection
      // (a dropped connection would make the next page pay for a new one, or fail once).
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      ssl: env.databaseSsl ? { rejectUnauthorized: false } : undefined,
    });
    // An idle client can error (e.g. database restarted). Log it, don't crash.
    pool.on("error", (err) => console.error("[db] idle client error:", err.message));
    globalForPool.__pgPool = pool;
  }
  return globalForPool.__pgPool;
}

/**
 * Get a connection from the pool, trying up to 3 times.
 * Retrying is safe HERE and only here: no query has been sent yet, so nothing can run twice.
 */
async function connectWithRetry(): Promise<PoolClient> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await getPool().connect();
    } catch (err) {
      const code = (err as { code?: string }).code;
      // A wrong password (28...) or a wrong database name (3D000) will not fix itself.
      const hopeless = code?.startsWith("28") || code === "3D000";
      if (hopeless || attempt >= RETRY_PAUSES_MS.length) throw err;
      // Log the short code when there is one: the long message can contain the server's address.
      console.warn(`[db] could not connect (${code ?? (err as Error).message}), trying again`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_PAUSES_MS[attempt]));
    }
  }
}

// While we hold a connection the pool does not listen for its errors, and an "error" event that nobody
// listens to stops the whole server. The query that was running (or the next one) reports the problem.
const ignoreError = () => {};

async function checkOut(): Promise<PoolClient> {
  const client = await connectWithRetry();
  client.on("error", ignoreError);
  return client;
}

/** Return a connection to the pool. Passing an error throws the connection away instead of reusing it. */
function giveBack(client: PoolClient, broken?: Error): void {
  client.removeListener("error", ignoreError);
  client.release(broken);
}

/**
 * Run one query. Always use $1, $2 placeholders - never build SQL from user input.
 * The query is sent ONCE: if it fails we cannot know whether the database already ran it.
 */
export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = await checkOut();
  let broken: Error | undefined;
  try {
    return (await client.query<T>(text, params)).rows;
  } catch (err) {
    // An ordinary SQL error (for example a duplicate email) leaves the connection fine, so keep it.
    if ((err as { severity?: string }).severity !== "ERROR") broken = err as Error;
    throw err;
  } finally {
    giveBack(client, broken);
  }
}

/** Run several queries as one all-or-nothing transaction. Only getting the connection is retried. */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await checkOut();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    // If even ROLLBACK fails, the connection is unusable: throw it away.
    await client.query("ROLLBACK").catch((rollbackError: Error) => {
      broken = rollbackError;
    });
    throw err;
  } finally {
    giveBack(client, broken);
  }
}
