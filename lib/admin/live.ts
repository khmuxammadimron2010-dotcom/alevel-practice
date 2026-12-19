// The teacher's live roster: every student with their status right now. Admin code (staff pages only); it never reads marks or schemes.
import { query } from "../db";
import { snapshotPresence } from "../presence";
import type { LiveStudent } from "../presence-types";

type StudentRow = { id: number; name: string; className: string | null };

// Who the students are changes rarely, so the list is kept for 30 seconds (the live part, who is online, is in memory).
const cache: Record<string, { at: number; rows: StudentRow[] } | undefined> = {};
const CACHE_MS = 30_000;

let visitCache: { at: number; map: Map<number, { startedAt: Date; lastSeenAt: Date }> } | null = null;

export function __resetLiveCache(): void {
  delete cache.student;
  delete cache.teacher;
  visitCache = null;
}

// The latest visit of every student (one query, kept for 5 seconds): "entered at" and "last online".
async function latestVisits(now: number) {
  if (visitCache && now - visitCache.at < 5_000) return visitCache.map;
  const rows = await query<{ userId: number; startedAt: Date; lastSeenAt: Date }>(
    `SELECT DISTINCT ON (user_id) user_id AS "userId", started_at AS "startedAt", last_seen_at AS "lastSeenAt"
       FROM student_visits ORDER BY user_id, started_at DESC`,
  );
  const map = new Map(rows.map((r) => [r.userId, { startedAt: r.startedAt, lastSeenAt: r.lastSeenAt }]));
  visitCache = { at: now, map };
  return map;
}

async function students(now: number, role: "student" | "teacher"): Promise<StudentRow[]> {
  const hit = cache[role];
  if (hit && now - hit.at < CACHE_MS) return hit.rows;
  const rows = await query<StudentRow>(
    `SELECT u.id, u.name, c.name AS "className" FROM users u LEFT JOIN classes c ON c.id = u.class_id WHERE u.role = $1 AND (u.role = 'student' OR u.teacher_status = 'approved') ORDER BY c.name NULLS LAST, lower(u.name)`,
    [role],
  );
  cache[role] = { at: now, rows };
  return rows;
}

/** role = "teacher" is for the Hakimov's own board only (the route checks requireAdmin). */
export async function getLiveRoster(now: number = Date.now(), role: "student" | "teacher" = "student"): Promise<LiveStudent[]> {
  const [rows, snap, visits] = [await students(now, role), snapshotPresence(now), await latestVisits(now)];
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
    const v = visits.get(r.id);
    const status = s ? s.status : "offline";
    const lastOnline = s && s.status === "offline" ? new Date(now - s.lastSeenSecondsAgo * 1000) : v?.lastSeenAt;
    return {
      id: r.id,
      name: r.name,
      className: r.className,
      status: s ? s.status : "offline",
      lastSeenSecondsAgo: s ? s.lastSeenSecondsAgo : null,
      enteredAt: v ? new Date(v.startedAt).toISOString() : null,
      lastOnlineAt: status === "offline" && lastOnline ? new Date(lastOnline).toISOString() : null,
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
