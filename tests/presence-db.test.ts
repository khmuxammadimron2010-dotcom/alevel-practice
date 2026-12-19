// Live student status and the visit log, on the in-memory Postgres with the REAL login guards (tests/security/env.ts).
//   - the presence engine: online / away / offline, new visits after a gap, visit rows, per-test counters (own in-progress test only)
//   - the report route: students only are tracked, strict input, same-site only
//   - the teacher's live roster and visits table: staff only, no secrets
//   - the copy / paste guard and the pages that carry it (source checks)
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/components/Avatar", async () => (await import("./helpers/sync-avatar")).syncAvatarModule());

import { loginAs, logout, outcome, resetRequest, seedWorld, type World } from "./security/env";
import { POST as presenceRoute } from "@/app/api/presence/route";
import { GET as liveData } from "@/app/admin/live/data/route";
import LivePage from "@/app/admin/live/page";
import StudentPage from "@/app/admin/students/[id]/page";
import PrivacyPage from "@/app/privacy/page";
import { __resetLiveCache, getLiveRoster } from "@/lib/admin/live";
import { __resetPresence, attemptIdFromPath, recordPresence, snapshotPresence } from "@/lib/presence";
import { getStartedAttempt } from "./presence-helpers";

let w: World;
const ROOT = path.resolve(__dirname, "..");
const one = async (sql: string, params: unknown[] = []) => (await w.rows(sql, params))[0];
const T0 = 1_800_000_000_000;

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost:3000/api/presence", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { host: "localhost:3000", "content-type": "application/json", ...headers },
  });
}

beforeAll(async () => {
  w = await seedWorld();
}, 60_000);
beforeEach(async () => {
  resetRequest();
  __resetPresence();
  __resetLiveCache();
  await w.db.run("DELETE FROM student_visits");
  await w.db.run("DELETE FROM attempts");
});

describe("the presence engine", () => {
  it("reads the test number from the page address", () => {
    expect(attemptIdFromPath("/test/17")).toBe(17);
    expect(attemptIdFromPath("/test/17/results")).toBe(17);
    for (const bad of ["/", "/dashboard", "/test/", "/test/abc", "/testx/5", "/admin/test/5", "/test/1234567890123"]) expect(attemptIdFromPath(bad)).toBeNull();
  });

  it("online while reporting, away when the tab is hidden, offline after 12 quiet seconds", async () => {
    await recordPresence(w.alice, { event: "beat", visible: true, path: "/dashboard" }, T0);
    expect(snapshotPresence(T0 + 1000)[0]).toMatchObject({ userId: w.alice, status: "online" });
    await recordPresence(w.alice, { event: "away", visible: false, path: "/dashboard" }, T0 + 5000);
    expect(snapshotPresence(T0 + 8000)[0]).toMatchObject({ status: "away", awayForSeconds: 3 });
    await recordPresence(w.alice, { event: "back", visible: true, path: "/dashboard" }, T0 + 9000);
    expect(snapshotPresence(T0 + 10_000)[0]).toMatchObject({ status: "online", awayForSeconds: 0 });
    expect(snapshotPresence(T0 + 9000 + 13_000)[0]).toMatchObject({ status: "offline" });
    await recordPresence(w.alice, { event: "leave", visible: false, path: "/dashboard" }, T0 + 20_000);
    expect(snapshotPresence(T0 + 20_000)).toEqual([]);
  });

  it("a hidden tab that keeps reporting (beat with visible=false) is away, not online", async () => {
    await recordPresence(w.alice, { event: "beat", visible: true, path: "/" }, T0);
    await recordPresence(w.alice, { event: "beat", visible: false, path: "/" }, T0 + 5000);
    expect(snapshotPresence(T0 + 6000)[0].status).toBe("away");
  });

  it("writes one visit row, keeps it up to date, and starts a new visit after a long silence", async () => {
    await recordPresence(w.alice, { event: "beat", visible: true, path: "/" }, T0);
    await recordPresence(w.alice, { event: "beat", visible: true, path: "/" }, T0 + 5000);
    await recordPresence(w.alice, { event: "away", visible: false, path: "/" }, T0 + 10_000);
    await recordPresence(w.alice, { event: "back", visible: true, path: "/" }, T0 + 40_000);
    await recordPresence(w.alice, { event: "beat", visible: true, path: "/" }, T0 + 70_000); // 60 s since the first report: flushed
    let visits = await w.rows("SELECT * FROM student_visits WHERE user_id = $1", [w.alice]);
    expect(visits).toHaveLength(1);
    expect(visits[0].active_seconds).toBeGreaterThanOrEqual(35);
    expect(visits[0].away_seconds).toBe(30);
    await recordPresence(w.alice, { event: "beat", visible: true, path: "/" }, T0 + 70_000 + 200_000); // quiet for 200 s: a new visit
    visits = await w.rows("SELECT id FROM student_visits WHERE user_id = $1 ORDER BY id", [w.alice]);
    expect(visits).toHaveLength(2);
  });

  it("leaving writes the visit's last-seen time at once", async () => {
    await recordPresence(w.bob, { event: "beat", visible: true, path: "/" }, T0);
    await recordPresence(w.bob, { event: "leave", visible: true, path: "/" }, T0 + 20_000);
    const v = await one("SELECT extract(epoch FROM last_seen_at) * 1000 AS seen, active_seconds FROM student_visits WHERE user_id = $1", [w.bob]);
    expect(Math.round(Number(v.seen))).toBe(T0 + 20_000);
    expect(v.active_seconds).toBe(20);
  });

  it("two reports in under 1.5 seconds count once", async () => {
    await recordPresence(w.alice, { event: "beat", visible: true, path: "/" }, T0);
    await recordPresence(w.alice, { event: "beat", visible: true, path: "/" }, T0 + 500);
    expect(snapshotPresence(T0 + 600)[0].lastSeenSecondsAgo).toBeGreaterThanOrEqual(0);
    expect(await w.rows("SELECT id FROM student_visits")).toHaveLength(1);
  });

  it("counts leaving the page, away seconds and blocked copy / paste on the student's OWN unfinished test only", async () => {
    const mine = await getStartedAttempt(w, w.alice);
    const bobs = await getStartedAttempt(w, w.bob);
    const p = `/test/${mine}`;
    await recordPresence(w.alice, { event: "beat", visible: true, path: p }, T0);
    await recordPresence(w.alice, { event: "away", visible: false, path: p }, T0 + 5000);
    await recordPresence(w.alice, { event: "back", visible: true, path: p }, T0 + 25_000);
    await recordPresence(w.alice, { event: "away", visible: false, path: p }, T0 + 30_000);
    await recordPresence(w.alice, { event: "paste", visible: false, path: p }, T0 + 31_000);
    await recordPresence(w.alice, { event: "leave", visible: false, path: p }, T0 + 40_000);
    const a = await one("SELECT away_count, away_seconds, paste_blocks, copy_blocks FROM attempts WHERE id = $1", [mine]);
    expect(a).toMatchObject({ away_count: 2, paste_blocks: 1, copy_blocks: 0 });
    expect(a.away_seconds).toBeGreaterThanOrEqual(20);
    // Alice pointing at Bob's test number changes nothing of Bob's
    await recordPresence(w.alice, { event: "paste", visible: true, path: `/test/${bobs}` }, T0 + 100_000);
    await recordPresence(w.alice, { event: "away", visible: false, path: `/test/${bobs}` }, T0 + 105_000);
    expect(await one("SELECT away_count, paste_blocks FROM attempts WHERE id = $1", [bobs])).toMatchObject({ away_count: 0, paste_blocks: 0 });
    // a finished test is not touched either
    await w.db.run("UPDATE attempts SET status = 'queued' WHERE id = $1", [mine]);
    await recordPresence(w.alice, { event: "paste", visible: true, path: p }, T0 + 200_000);
    expect((await one("SELECT paste_blocks FROM attempts WHERE id = $1", [mine])).paste_blocks).toBe(1);
  });
});

describe("the report route", () => {
  it("logged out = 401; nothing stored", async () => {
    logout();
    expect((await presenceRoute(post({ event: "beat", visible: true, path: "/" }))).status).toBe(401);
    expect(snapshotPresence()).toEqual([]);
  });

  it("a student is tracked (the id comes from the session); a teacher and the Hakimov are not", async () => {
    loginAs(w.alice);
    expect((await presenceRoute(post({ event: "beat", visible: true, path: "/dashboard", userId: w.bob }))).status).toBe(204);
    expect(snapshotPresence().map((s) => s.userId)).toEqual([w.alice]); // a userId sent by the browser is ignored
    __resetPresence();
    loginAs(w.adminId);
    expect((await presenceRoute(post({ event: "beat", visible: true, path: "/" }))).status).toBe(204);
    expect(snapshotPresence()).toEqual([]);
  });

  it("refuses junk: bad JSON, unknown events, huge bodies, a cross-site POST", async () => {
    loginAs(w.alice);
    expect((await presenceRoute(post("not json"))).status).toBe(400);
    expect((await presenceRoute(post({ event: "hack", visible: true, path: "/" }))).status).toBe(400);
    expect((await presenceRoute(post({ visible: true }))).status).toBe(400);
    expect((await presenceRoute(post("null"))).status).toBe(400);
    expect((await presenceRoute(post({ event: "beat", path: "x".repeat(5000) }))).status).toBe(413);
    expect((await presenceRoute(post({ event: "beat", visible: true, path: "/" }, { origin: "https://evil.example" }))).status).toBe(403);
    expect(snapshotPresence()).toEqual([]);
  });
});

describe("the teacher's live roster and visits", () => {
  it("lists every student with the right status, the open test and the counters, and nothing private", async () => {
    const attemptId = await getStartedAttempt(w, w.alice);
    await recordPresence(w.alice, { event: "beat", visible: true, path: `/test/${attemptId}` }, Date.now());
    await recordPresence(w.alice, { event: "paste", visible: true, path: `/test/${attemptId}` }, Date.now() + 2000);
    const roster = await getLiveRoster();
    expect(roster.map((s) => s.id).sort()).toEqual([w.alice, w.bob].sort());
    const alice = roster.find((s) => s.id === w.alice)!;
    expect(alice).toMatchObject({ name: "Alice", status: "online", className: "Year 12A", topic: "Binary", pasteBlocks: 1, awayCount: 0 });
    expect(roster.find((s) => s.id === w.bob)).toMatchObject({ status: "offline", lastSeenSecondsAgo: null, topic: null });
    const text = JSON.stringify(roster);
    expect(text).not.toMatch(/email|password|redteam\.test|mark_scheme|correct/i);
  });

  it("the live data route and page are for staff only", async () => {
    for (const as of [null, w.alice]) {
      if (as === null) logout();
      else loginAs(as);
      expect((await outcome(() => liveData())).kind).toBe("redirect");
      expect((await outcome(() => LivePage())).kind).toBe("redirect");
    }
    loginAs(w.adminId);
    const res = await liveData();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(Array.isArray(await res.json())).toBe(true);
    expect((await outcome(() => LivePage())).kind).toBe("ok");
  });

  it("the student's page shows their visits to the teacher", async () => {
    await recordPresence(w.alice, { event: "beat", visible: true, path: "/" }, Date.now());
    await recordPresence(w.alice, { event: "leave", visible: true, path: "/" }, Date.now() + 61_000);
    loginAs(w.adminId);
    const result = await outcome(() => StudentPage({ params: Promise.resolve({ id: String(w.alice) }), searchParams: Promise.resolve({}) }));
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      const html = renderToStaticMarkup(result.value as never);
      expect(html).toContain("Visits to the site");
      expect(html).toMatch(/<td>\d+ min<\/td>/);
    }
  });
});

describe("the copy / paste guard and the notice to students", () => {
  const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");

  it("the test page wraps the form in the guard; the guard blocks paste, drop, copy, cut and the right-click menu and counts them", () => {
    expect(read("app/test/[attemptId]/page.tsx")).toMatch(/className="test-guarded"[\s\S]*<TestGuard \/>[\s\S]*<TestForm/);
    const guard = read("app/test/[attemptId]/TestGuard.tsx");
    for (const ev of ["paste", "drop", "copy", "cut", "contextmenu", "beforeinput"]) expect(guard).toContain(`"${ev}"`);
    expect(guard).toMatch(/preventDefault/);
    expect(guard).toMatch(/insertFromPaste/);
    expect(guard).toContain("/api/presence");
  });

  it("only students and approved teachers get the presence reporter, and it asks nothing from the browser but the event", () => {
    const layout = read("app/layout.tsx");
    expect(layout).toMatch(/\(full\?\.role === "student" \|\| full\?\.role === "teacher"\) && <PresenceBeat \/>/);
    const beat = read("components/PresenceBeat.tsx");
    expect(beat).not.toMatch(/userId|localStorage|document\.cookie/);
  });

  it("the privacy page says what is recorded", async () => {
    const html = renderToStaticMarkup(await PrivacyPage());
    expect(html).toContain("When you are on the site");
    expect(html).toMatch(/copy and paste are switched off/i);
  });

  it("the stylesheet defines every class the live board and the guard use", () => {
    const css = read("app/globals.css");
    for (const c of [".live-grid", ".live-card", ".live-card-online", ".live-card-away", ".live-card-offline", ".live-dot", ".live-status", ".live-name", ".live-meta", ".live-bar", ".live-counts", ".live-class", ".test-guarded", ".test-notice"]) {
      expect(css, c).toContain(c);
    }
  });

  it("a server restart does not start a new visit: a visit alive a moment ago carries on (a deploy must not reset 'came in')", async () => {
    await recordPresence(w.alice, { event: "beat", visible: true, path: "/dashboard" }, T0);
    await recordPresence(w.alice, { event: "beat", visible: true, path: "/dashboard" }, T0 + 70_000); // flushes: last_seen_at is saved
    const first = await w.rows("SELECT id FROM student_visits WHERE user_id = $1", [w.alice]);
    __resetPresence(); // the server restarted: memory is empty
    await recordPresence(w.alice, { event: "beat", visible: true, path: "/dashboard" }, T0 + 110_000);
    expect(await w.rows("SELECT id FROM student_visits WHERE user_id = $1", [w.alice])).toEqual(first); // still ONE visit
    __resetPresence(); // restarted again, but the student came back much later: a new visit
    await recordPresence(w.alice, { event: "beat", visible: true, path: "/dashboard" }, T0 + 110_000 + 20 * 60_000);
    expect((await w.rows("SELECT id FROM student_visits WHERE user_id = $1", [w.alice])).length).toBe(2);
  });
});

describe("teachers online (Hakimov only)", () => {
  it("only the Hakimov may ask for the teachers board", async () => {
    loginAs(w.alice);
    expect((await outcome(() => liveData(new Request("http://x/admin/live/data?who=teachers")))).kind).toBe("redirect");
    loginAs(w.adminId);
    const res = await liveData(new Request("http://x/admin/live/data?who=teachers"));
    expect(res.status).toBe(200);
    expect(Array.isArray(await res.json())).toBe(true);
  });
});
