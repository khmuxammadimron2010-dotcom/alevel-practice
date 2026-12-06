// lib/db.ts on a bad network: opening a connection is retried, a query is never sent twice.
// A FAKE pool is put where lib/db.ts keeps its pool, so nothing is contacted.
import { EventEmitter } from "node:events";
import { getDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { query, withTransaction } from "@/lib/db";

const globalForPool = globalThis as unknown as { __pgPool?: unknown };

/** One fake connection. `fail` says which SQL text should fail, and with what. */
function fakeClient(fail: Record<string, Error> = {}) {
  const sent: string[] = [];
  return Object.assign(new EventEmitter(), {
    sent,
    release: vi.fn(),
    query: vi.fn(async (text: string) => {
      sent.push(text);
      if (fail[text]) throw fail[text];
      return { rows: [{ text }] };
    }),
  });
}

/** connect() gives these results one by one: an Error is thrown, anything else is the connection. */
function fakePool(...results: unknown[]) {
  const connect = vi.fn(async () => {
    const next = results.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  globalForPool.__pgPool = { connect };
  return connect;
}

const timeout = () => new Error("timeout exceeded when trying to connect");
const dropped = () => new Error("Connection terminated unexpectedly");
const duplicate = () => Object.assign(new Error("duplicate key"), { severity: "ERROR", code: "23505" });

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterAll(() => {
  delete globalForPool.__pgPool;
});

describe("connecting", () => {
  it("gives each IP address more than Node's short default", () => {
    expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(2500);
  });

  it("tries again when the connection fails, then sends the query exactly once", async () => {
    const client = fakeClient();
    const connect = fakePool(timeout(), timeout(), client);
    await expect(query("INSERT 1")).resolves.toEqual([{ text: "INSERT 1" }]);
    expect(connect).toHaveBeenCalledTimes(3);
    expect(client.sent).toEqual(["INSERT 1"]);
    expect(client.release).toHaveBeenCalledWith(undefined);
  });

  it("stops after three attempts", async () => {
    const connect = fakePool(timeout(), timeout(), timeout(), fakeClient());
    await expect(query("SELECT 1")).rejects.toThrow("timeout exceeded");
    expect(connect).toHaveBeenCalledTimes(3);
  });

  it("does not retry a wrong password", async () => {
    const connect = fakePool(Object.assign(new Error("password authentication failed"), { code: "28P01" }), fakeClient());
    await expect(query("SELECT 1")).rejects.toThrow("password");
    expect(connect).toHaveBeenCalledTimes(1);
  });
});

describe("a query that fails", () => {
  it("is not sent again, and the broken connection is thrown away", async () => {
    const error = dropped();
    const client = fakeClient({ "INSERT 1": error });
    const connect = fakePool(client, fakeClient());
    await expect(query("INSERT 1")).rejects.toBe(error);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(client.sent).toEqual(["INSERT 1"]);
    expect(client.release).toHaveBeenCalledWith(error);
  });

  it("keeps the connection after an ordinary SQL error", async () => {
    const client = fakeClient({ "INSERT 1": duplicate() });
    fakePool(client);
    await expect(query("INSERT 1")).rejects.toThrow("duplicate key");
    expect(client.release).toHaveBeenCalledWith(undefined);
  });

  it("a connection that drops while in use does not crash the process", async () => {
    const client = fakeClient();
    client.query.mockImplementationOnce(async () => {
      client.emit("error", dropped()); // without a listener this would throw
      throw dropped();
    });
    fakePool(client);
    await expect(query("SELECT 1")).rejects.toThrow("terminated");
    expect(client.listenerCount("error")).toBe(0); // our listener is removed again
  });
});

describe("transactions", () => {
  const work = async (client: { query: (text: string) => Promise<unknown> }) => {
    await client.query("UPDATE 1");
    return "done";
  };

  it("retries only the connecting; BEGIN, the work and COMMIT happen once", async () => {
    const client = fakeClient();
    const connect = fakePool(timeout(), client);
    await expect(withTransaction(work)).resolves.toBe("done");
    expect(connect).toHaveBeenCalledTimes(2);
    expect(client.sent).toEqual(["BEGIN", "UPDATE 1", "COMMIT"]);
    expect(client.release).toHaveBeenCalledWith(undefined);
  });

  it("rolls back a failed statement and does not run the work again", async () => {
    const client = fakeClient({ "UPDATE 1": duplicate() });
    const connect = fakePool(client, fakeClient());
    await expect(withTransaction(work)).rejects.toThrow("duplicate key");
    expect(connect).toHaveBeenCalledTimes(1);
    expect(client.sent).toEqual(["BEGIN", "UPDATE 1", "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledWith(undefined);
  });

  it("sends COMMIT once when the connection drops during it, and discards the connection", async () => {
    const error = dropped();
    const client = fakeClient({ COMMIT: error, ROLLBACK: dropped() });
    const connect = fakePool(client, fakeClient());
    await expect(withTransaction(work)).rejects.toBe(error);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(client.sent).toEqual(["BEGIN", "UPDATE 1", "COMMIT", "ROLLBACK"]);
    expect(client.release.mock.calls[0][0]).toBeInstanceOf(Error);
  });
});
