// One shared Postgres connection pool per server process.
import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { env } from "./env";

// Kept on globalThis so dev-mode hot reloads don't open a new pool every time.
const globalForPool = globalThis as unknown as { __pgPool?: Pool };

export function getPool(): Pool {
  if (!globalForPool.__pgPool) {
    const pool = new Pool({
      connectionString: env.databaseUrl,
      // Small pool: pages do 1-3 quick indexed queries, so 10 connections is
      // plenty for hundreds of students and stays far below Postgres' limit.
      max: env.dbPoolMax,
      // Opening a connection to a remote database (Neon) costs several network round trips (TCP + TLS +
      // login), often 100-500 ms. So the pool never closes its last two idle connections, even when nobody is
      // using the site: the first page opened after a quiet minute does not pay for a new connection.
      min: Math.min(2, env.dbPoolMax),
      idleTimeoutMillis: 60_000,
      // TCP keep-alive stops routers / the database's proxy from silently dropping an idle connection
      // (a dropped connection would make the next page pay for a new one, or fail once).
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      ssl: env.databaseSsl ? { rejectUnauthorized: false } : undefined,
    });
    // An idle client can error (e.g. database restarted). Log it, don't crash.
    pool.on("error", (err) => console.error("[db] idle client error:", err.message));
    globalForPool.__pgPool = pool;
  }
  return globalForPool.__pgPool;
}

/** Run one query. Always use $1, $2 placeholders - never build SQL from user input. */
export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const result = await getPool().query<T>(text, params);
  return result.rows;
}

/** Run several queries as one all-or-nothing transaction. */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
