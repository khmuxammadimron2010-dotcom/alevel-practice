// Who is on the site RIGHT NOW (students), and the visit history.
//
//  - The live state (online / away / offline) is kept in the server's MEMORY: with 300 students sending a "still here" message every
//    5 seconds the database would be busy for nothing. The site runs as ONE server (railway.json); a restart just shows everybody offline
//    for a few seconds until their pages report in again.
//  - A VISIT row (student_visits) is written when a student arrives and updated about once a minute and when they leave, so the teacher
//    can see when each student came and left, and how long the tab was in front.
//  - During a test the attempt also counts how many times the student left the page and how many paste / copy attempts were blocked.
//
// Everything here is best effort: a failed database write is logged, never thrown at the student's page.
import { query } from "./db";
import { OFFLINE_AFTER_SECONDS } from "./presence-constants";
import type { PresenceStatus } from "./presence-types";

export type PresenceEvent = "beat" | "away" | "back" | "leave" | "paste" | "copy";
export type PresenceInput = { event: PresenceEvent; visible: boolean; path: string };

const NEW_VISIT_AFTER_MS = 90_000; // quiet this long = the next report starts a new visit
const FLUSH_MS = 60_000; // visit rows are updated at most this often
const MIN_GAP_MS = 1_500; // reports closer together than this (a second tab, a loop) are ignored
const RESUME_WITHIN_MS = 5 * 60_000; // after a server restart, a visit that was alive this recently carries on (a deploy must not reset "came in")
const MAX_ELAPSED_MS = 30_000; // one report never adds more than this to the counters

type Entry = {
  state: "online" | "away";
  lastSeen: number;
  lastTick: number;
  awaySince: number | null;
  visitId: number | null;
  lastFlush: number;
  active: number; // seconds, this visit
  away: number; // seconds, this visit
  attemptId: number | null; // the test page they are on (checked against the database before anything is counted)
  pendingAttemptAway: number; // seconds away during a test, not yet written
};

const g = globalThis as unknown as { __presence?: Map<number, Entry> };
const store = (): Map<number, Entry> => (g.__presence ??= new Map());

/** For tests: forget everybody. */
export function __resetPresence(): void {
  g.__presence = new Map();
}

/** "/test/17" or "/test/17/results" -> 17. Anything else = null. */
export function attemptIdFromPath(path: string): number | null {
  const m = /^\/test\/(\d{1,9})(?:\/|$)/.exec(path);
  return m ? Number(m[1]) : null;
}

async function safe(label: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.error(`[presence] ${label} failed:`, err instanceof Error ? err.message : err);
  }
}

async function flush(userId: number, e: Entry, now: number): Promise<void> {
  e.lastFlush = now;
  const pending = e.pendingAttemptAway;
  e.pendingAttemptAway = 0;
  if (e.visitId !== null) {
    await safe("visit update", () =>
      query("UPDATE student_visits SET last_seen_at = to_timestamp($2::double precision / 1000), active_seconds = $3, away_seconds = $4 WHERE id = $1", [e.visitId, e.lastSeen, e.active, e.away]),
    );
  }
  if (pending > 0 && e.attemptId !== null) {
    await safe("test away seconds", () =>
      query("UPDATE attempts SET away_seconds = away_seconds + $3 WHERE id = $1 AND user_id = $2 AND status = 'in_progress'", [e.attemptId, userId, pending]),
    );
  }
}

/** One report from a student's page. `now` is a parameter so tests can move the clock. */
export async function recordPresence(userId: number, input: PresenceInput, now: number = Date.now()): Promise<void> {
  const map = store();
  let e = map.get(userId);
  const hadEntry = !!e;

  // A first report, or one after a long silence: a NEW visit begins (and the old one keeps its last-seen time).
  if (!e || now - e.lastSeen > NEW_VISIT_AFTER_MS) {
    if (e) await flush(userId, e, now);
    e = { state: "online", lastSeen: now, lastTick: now, awaySince: null, visitId: null, lastFlush: now, active: 0, away: 0, attemptId: null, pendingAttemptAway: 0 };
    map.set(userId, e);
    await safe("visit start", async () => {
      // No memory of this student at all = the server (re)started. If their last visit was alive a moment ago, it is the SAME visit.
      if (!hadEntry) {
        const last = await query<{ id: string; active_seconds: number; away_seconds: number }>(
          `SELECT id, active_seconds, away_seconds FROM student_visits
            WHERE user_id = $1 AND last_seen_at > to_timestamp(($2::double precision - $3::double precision) / 1000) ORDER BY started_at DESC LIMIT 1`,
          [userId, now, RESUME_WITHIN_MS],
        );
        if (last[0]) {
          e!.visitId = Number(last[0].id);
          e!.active = last[0].active_seconds;
          e!.away = last[0].away_seconds;
          return;
        }
      }
      const rows = await query<{ id: string }>("INSERT INTO student_visits (user_id) VALUES ($1) RETURNING id", [userId]);
      e!.visitId = rows[0] ? Number(rows[0].id) : null;
    });
  } else if (now - e.lastSeen < MIN_GAP_MS && input.event === "beat") {
    return; // too soon: nothing new
  }

  // Time since the previous report goes to "in front" or "away" (whichever state they were in).
  const elapsed = Math.min(Math.max(now - e.lastTick, 0), MAX_ELAPSED_MS) / 1000;
  if (e.state === "away") {
    e.away += elapsed;
    if (e.attemptId !== null) e.pendingAttemptAway += elapsed;
  } else {
    e.active += elapsed;
  }
  e.lastTick = now;
  e.lastSeen = now;
  e.attemptId = attemptIdFromPath(input.path);

  if (input.event === "leave") {
    // The page is closing: the visit ends now (its "left" time is this goodbye) and the student counts as offline at once.
    await flush(userId, e, now);
    map.delete(userId);
    return;
  }

  const visible = input.event === "away" ? false : input.event === "back" ? true : input.visible;
  if (visible) {
    e.state = "online";
    e.awaySince = null;
  } else if (e.state !== "away") {
    e.state = "away";
    e.awaySince = now;
    if (e.attemptId !== null) {
      const attemptId = e.attemptId;
      await safe("test away count", () => query("UPDATE attempts SET away_count = away_count + 1 WHERE id = $1 AND user_id = $2 AND status = 'in_progress'", [attemptId, userId]));
    }
  }

  if ((input.event === "paste" || input.event === "copy") && e.attemptId !== null) {
    const attemptId = e.attemptId;
    await safe("test block count", () =>
      input.event === "paste"
        ? query("UPDATE attempts SET paste_blocks = paste_blocks + 1 WHERE id = $1 AND user_id = $2 AND status = 'in_progress'", [attemptId, userId])
        : query("UPDATE attempts SET copy_blocks = copy_blocks + 1 WHERE id = $1 AND user_id = $2 AND status = 'in_progress'", [attemptId, userId]),
    );
  }

  if (now - e.lastFlush >= FLUSH_MS) await flush(userId, e, now);
}

export type PresenceSnapshot = { userId: number; status: PresenceStatus; lastSeenSecondsAgo: number; awayForSeconds: number; attemptId: number | null };

/** Everyone the server has heard from since it started, with their status right now. */
export function snapshotPresence(now: number = Date.now()): PresenceSnapshot[] {
  const out: PresenceSnapshot[] = [];
  for (const [userId, e] of store()) {
    const ago = Math.max(0, Math.round((now - e.lastSeen) / 1000));
    const status: PresenceStatus = ago > OFFLINE_AFTER_SECONDS ? "offline" : e.state;
    out.push({ userId, status, lastSeenSecondsAgo: ago, awayForSeconds: status === "away" && e.awaySince ? Math.round((now - e.awaySince) / 1000) : 0, attemptId: e.attemptId });
  }
  return out;
}
