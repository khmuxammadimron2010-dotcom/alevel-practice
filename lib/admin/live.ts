// The teacher's live roster: every student with their status right now. Admin code (staff pages only); it never reads marks or schemes.
import { query } from "../db";
import { snapshotPresence } from "../presence";
import type { LiveStudent } from "../presence-types";

type StudentRow = { id: number; name: string; className: string | null };

// Who the students are changes rarely, so the list is kept for 30 seconds (the live part, who is online, is in memory).
let cache: { at: number; rows: StudentRow[] } | null = null;
const CACHE_MS = 30_000;

export function __resetLiveCache(): void {
  cache = null;
}

async function students(now: number): Promise<StudentRow[]> {
  if (cache && now - cache.at < CACHE_MS) return cache.rows;
  const rows = await query<StudentRow>(
    `SELECT u.id, u.name, c.name AS "className" FROM users u LEFT JOIN classes c ON c.id = u.class_id WHERE u.role = 'student' ORDER BY c.name NULLS LAST, lower(u.name)`,
  );
  cache = { at: now, rows };
  return rows;
}

export async function getLiveRoster(now: number = Date.now()): Promise<LiveStudent[]> {
  const [rows, snap] = [await students(now), snapshotPresence(now)];
  const live = new Map(snap.map((s) => [s.userId, s]));

  // The tests that online students have open (one query for all of them).
  const attemptIds = snap.filter((s) => s.attemptId !== null && s.status !== "offline").map((s) => s.attemptId as number);
  const tests = new Map<number, { topic: string | null; awayCount: number; pasteBlocks: number }>();
  if (attemptIds.length > 0) {
    const found = await query<{ id: number; userId: number; topic: string | null; awayCount: number; pasteBlocks: number }>(
      `SELECT a.id, a.user_id AS "userId", t.name AS topic, a.away_count AS "awayCount", (a.paste_blocks + a.copy_blocks) AS "pasteBlocks"
         FROM attempts a LEFT JOIN topics t ON t.id = a.topic_id WHERE a.id = ANY($1::int[]) AND a.status = 'in_progress'`,
      [attemptIds],
    );
    for (const f of found) tests.set(f.userId, { topic: f.topic ?? "a test", awayCount: f.awayCount, pasteBlocks: f.pasteBlocks });
  }

  return rows.map((r) => {
    const s = live.get(r.id);
    const t = s && s.status !== "offline" ? tests.get(r.id) : undefined;
    return {
      id: r.id,
      name: r.name,
      className: r.className,
      status: s ? s.status : "offline",
      lastSeenSecondsAgo: s ? s.lastSeenSecondsAgo : null,
      awayForSeconds: s ? s.awayForSeconds : 0,
      topic: t?.topic ?? null,
      awayCount: t ? t.awayCount : null,
      pasteBlocks: t ? t.pasteBlocks : null,
    };
  });
}

export type VisitRow = { id: number; startedAt: Date; lastSeenAt: Date; activeSeconds: number; awaySeconds: number };

/** A student's visits, newest first (50). The teacher's "Visits" table. */
export async function getStudentVisits(userId: number): Promise<VisitRow[]> {
  return query<VisitRow>(
    `SELECT id::int AS id, started_at AS "startedAt", last_seen_at AS "lastSeenAt", active_seconds AS "activeSeconds", away_seconds AS "awaySeconds"
       FROM student_visits WHERE user_id = $1 ORDER BY started_at DESC LIMIT 50`,
    [userId],
  );
}
