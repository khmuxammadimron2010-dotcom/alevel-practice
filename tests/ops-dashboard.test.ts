// Job I (operations): the dashboard's "last updated" time, the amber / red AI cap notices, the worker advice, the
// teacher's "N answers need review" notice, and the backup / health-check safety rules.
// Everything runs on the in-memory Postgres (tests/helpers/pglite.ts); no real database is ever touched, and the
// backup script is only READ as text here (it is never executed).
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// The client component only calls router.refresh(); it has no meaning in a static render.
vi.mock("@/components/AutoRefresh", () => ({ AutoRefresh: () => null }));

// Who is logged in. requireStaff behaves like the real one: students are sent away (here: it throws).
const session = vi.hoisted(() => ({ role: "admin" as "admin" | "teacher" | "student" }));
vi.mock("@/lib/auth", () => ({
  requireStaff: async () => {
    if (session.role === "student") throw new Error("REDIRECTED_AWAY");
    return { id: 1, email: "staff@example.com", name: "Staff", role: session.role, teacherStatus: session.role === "teacher" ? "approved" : null, classId: null, className: null, mustChangePassword: false };
  },
}));
// A teacher's own numbers are tested in teachers-db; here only the notice matters.
const teacherNumbers = vi.hoisted(() => ({ needsReview: 0 }));
vi.mock("@/lib/admin/teachers", () => ({
  getTeacherHome: async () => ({ classes: [{ id: 1, name: "Class A", students: 2 }], students: 2, needsReview: teacherNumbers.needsReview }),
}));

import { memoryDb } from "./helpers/pglite";
import { capStatus, formatClock, getDashboardStats, workerAdvice } from "@/lib/admin/dashboard";
import { setMarkingState } from "@/lib/marking-status";
import AdminPage from "@/app/admin/page";

const ROOT = path.resolve(__dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");

let db: Awaited<ReturnType<typeof memoryDb>>;
const CAP = 1000;

/** Today's AI usage = `total` tokens (all counted as input). */
async function useTokens(total: number) {
  await db.run("DELETE FROM ai_usage");
  await db.run("INSERT INTO ai_usage (day, input_tokens, output_tokens, requests) VALUES ((now() AT TIME ZONE 'UTC')::date, $1, 0, 1)", [total]);
}
async function renderAdmin(): Promise<string> {
  let page = (await AdminPage()) as { props: { children?: unknown } };
  // A teacher gets <AutoRefresh/> + <TeacherHome/>, and TeacherHome is an async server component that a plain
  // static render cannot wait for: call it here and render what it returns.
  if (session.role === "teacher") {
    const children = page.props.children as { type: () => Promise<unknown> }[];
    page = (await children[1].type()) as typeof page;
  }
  return renderToStaticMarkup(page as never);
}

beforeEach(async () => {
  db = await memoryDb();
  session.role = "admin";
  teacherNumbers.needsReview = 0;
  setMarkingState({ mode: "idle", reason: null, pausedUntil: 0 });
  process.env.AI_DAILY_TOKEN_CAP = String(CAP);
});
afterEach(() => {
  delete process.env.AI_DAILY_TOKEN_CAP;
  vi.useRealTimers();
  setMarkingState({ mode: "off", reason: null, pausedUntil: 0 });
});

describe("AI cap numbers (pure)", () => {
  it("79% is quiet, 80% is nearly, 100% is reached (and no longer 'nearly')", () => {
    expect(capStatus(799, 1000)).toEqual({ capReached: false, capNearlyReached: false, capPercent: 79 });
    expect(capStatus(800, 1000)).toEqual({ capReached: false, capNearlyReached: true, capPercent: 80 });
    expect(capStatus(999, 1000)).toMatchObject({ capReached: false, capNearlyReached: true });
    expect(capStatus(1000, 1000)).toEqual({ capReached: true, capNearlyReached: false, capPercent: 100 });
    expect(capStatus(5000, 1000)).toMatchObject({ capReached: true, capNearlyReached: false });
  });
  it("is exact on the default cap of 2,000,000 (1,599,999 is not 80%, 1,600,000 is)", () => {
    expect(capStatus(1_599_999, 2_000_000).capNearlyReached).toBe(false);
    expect(capStatus(1_600_000, 2_000_000).capNearlyReached).toBe(true);
  });
  it("'none' (no cap) never warns", () => {
    expect(capStatus(99_999_999, null)).toEqual({ capReached: false, capNearlyReached: false, capPercent: null });
  });
});

describe("dashboard numbers from the database", () => {
  it("79% / 80% / 100% of the cap", async () => {
    await useTokens(790);
    expect((await getDashboardStats(CAP)).ai).toMatchObject({ capNearlyReached: false, capReached: false, capPercent: 79 });
    await useTokens(800);
    expect((await getDashboardStats(CAP)).ai).toMatchObject({ capNearlyReached: true, capReached: false, capPercent: 80 });
    await useTokens(1000);
    expect((await getDashboardStats(CAP)).ai).toMatchObject({ capNearlyReached: false, capReached: true, capPercent: 100 });
  });
  it("no cap: never warns, whatever was used", async () => {
    await useTokens(50_000_000);
    expect((await getDashboardStats(null)).ai).toMatchObject({ cap: null, capNearlyReached: false, capReached: false, capPercent: null });
  });
});

describe("the Main Admin page", () => {
  it("shows no cap notice at 79%", async () => {
    await useTokens(790);
    const html = await renderAdmin();
    expect(html).not.toContain("AI cap nearly reached");
    expect(html).not.toContain("Daily token cap reached");
  });
  it("shows the amber notice at 80%, with the percentage, and not the red one", async () => {
    await useTokens(800);
    const html = await renderAdmin();
    expect(html).toContain("AI cap nearly reached");
    expect(html).toContain("80%");
    expect(html).toContain("notice-amber");
    expect(html).not.toContain("Daily token cap reached");
  });
  it("shows the red notice at 100% and no amber one", async () => {
    await useTokens(1000);
    const html = await renderAdmin();
    expect(html).toContain("Daily token cap reached");
    expect(html).not.toContain("AI cap nearly reached");
  });
  it("AI_DAILY_TOKEN_CAP=none: no notices, and the tile says 'none'", async () => {
    process.env.AI_DAILY_TOKEN_CAP = "none";
    await useTokens(50_000_000);
    const html = await renderAdmin();
    expect(html).not.toContain("AI cap nearly reached");
    expect(html).not.toContain("Daily token cap reached");
    expect(html).toContain(">none<");
  });

  it("shows 'Last updated hh:mm:ss' and the time follows the server clock (so it moves with each refresh)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T10:11:12Z"));
    const first = await renderAdmin();
    expect(first).toMatch(/Last updated 10:11:12 UTC/);
    vi.setSystemTime(new Date("2026-11-28T10:11:22Z"));
    expect(await renderAdmin()).toMatch(/Last updated 10:11:22 UTC/);
    expect(formatClock(new Date("2026-11-28T03:04:05Z"))).toBe("03:04:05 UTC");
  });

  it("explains paused and stopped in plain words with the next step", async () => {
    setMarkingState({ mode: "stopped", reason: "invalid API key", pausedUntil: 0 });
    let html = await renderAdmin();
    for (const word of ["ANTHROPIC_API_KEY", "billing", "server log"]) expect(html).toContain(word);
    expect(html).toContain('role="alert"');

    setMarkingState({ mode: "paused", reason: "daily cap", pausedUntil: 0 });
    html = await renderAdmin();
    expect(html).toContain("AI_DAILY_TOKEN_CAP");
    expect(html).toContain("server log");

    setMarkingState({ mode: "idle", reason: null, pausedUntil: 0 });
    html = await renderAdmin();
    expect(html).not.toContain("Check, in this order");
  });

  it("every worker state has text, and only the ones that need action have a next step", () => {
    for (const mode of ["off", "idle", "working", "paused", "stopped"] as const) expect(workerAdvice(mode).text.length).toBeGreaterThan(10);
    expect(workerAdvice("idle").nextStep).toBeNull();
    expect(workerAdvice("working").nextStep).toBeNull();
    for (const mode of ["off", "paused", "stopped"] as const) expect(workerAdvice(mode).nextStep).toBeTruthy();
  });
});

describe("a teacher's dashboard", () => {
  it("shows 'N answers need review' as a link, singular for one, nothing for zero", async () => {
    session.role = "teacher";
    teacherNumbers.needsReview = 3;
    const html = await renderAdmin();
    expect(html).toMatch(/3 answers need review/);
    expect(html).toContain('href="/admin/review"');
    expect(html).toMatch(/Last updated \d\d:\d\d:\d\d UTC/);
    teacherNumbers.needsReview = 1;
    expect(await renderAdmin()).toMatch(/1 answer needs review/);
    teacherNumbers.needsReview = 0;
    expect(await renderAdmin()).not.toContain("need review");
  });
  it("does not show the Main Admin's queue or AI usage to a teacher", async () => {
    session.role = "teacher";
    await useTokens(900);
    const html = await renderAdmin();
    expect(html).not.toContain("AI cap nearly reached");
    expect(html).not.toContain("AI usage today");
  });
  it("a student is turned away (staff only)", async () => {
    session.role = "student";
    await expect(AdminPage()).rejects.toThrow("REDIRECTED_AWAY");
  });
});

describe("backups and health check (static checks, nothing is run)", () => {
  const script = read("scripts/backup-nightly.sh");

  it("the backup script only exports: it never imports, never writes SQL, never reads .env or prints the address", () => {
    expect(script).toContain("node scripts/db-export.mjs all");
    expect(script).not.toMatch(/db-import/);
    expect(script).not.toMatch(/\b(psql|pg_restore|DROP|TRUNCATE|INSERT|UPDATE|DELETE\s+FROM|ALTER)\b/);
    expect(script).not.toMatch(/(source|^\.)\s+\S*\.env/m); // the settings come from the environment, no .env file is read
    expect(script).not.toMatch(/set -x/);
    expect(script).not.toMatch(/(echo|printf)[^\n]*\$\{?SOURCE_DATABASE_URL/);
    expect(script).toMatch(/^set -euo pipefail$/m);
    expect(script).toMatch(/KEEP="\$\{BACKUP_KEEP:-14\}"/); // keep 14 by default
  });
  it("the export script it calls opens no write statements", () => {
    const exp = read("scripts/db-export.mjs") + read("scripts/db-copy.mjs").split("export async function importDump")[0];
    expect(exp).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE|ALTER)\b\s/);
  });
  it("only deletes its own backup files", () => {
    const removals = script.split("\n").filter((l) => /\brm\b/.test(l));
    expect(removals.length).toBeGreaterThan(0);
    for (const line of removals) expect(line).toMatch(/\$FILE|\$old/);
  });
  it("backups/ is ignored by git and by railway, and the README warns about personal data", () => {
    for (const file of [".gitignore", ".railwayignore"]) expect(read(file).split("\n").map((l) => l.trim())).toContain("backups/");
    const readme = read("README.md");
    expect(readme).toContain("scripts/backup-nightly.sh");
    expect(readme).toMatch(/backup is personal data/i);
    expect(readme).toContain("db-import.mjs");
    expect(readme).toContain("Know when it breaks");
  });
  it("/api/health returns only ok and one word, no details", () => {
    const route = read("app/api/health/route.ts");
    expect(route).toContain("Response.json({ ok: true, marking: getMarkingState().mode })");
    expect(route).toContain("Response.json({ ok: false }, { status: 503 })");
    expect(route).not.toMatch(/process\.env|env\./);
    expect(route).not.toMatch(/reason|err\.message|error\.message|console\./);
  });
});

describe("the amber notice colours are readable in both themes", () => {
  // WCAG contrast, computed from the variables in globals.css.
  const css = read("app/globals.css");
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  const block = (start: string) => {
    const from = css.indexOf(start);
    return css.slice(from, css.indexOf("\n}", from));
  };
  const value = (b: string, name: string) => b.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))![1];
  for (const [theme, start] of [["light", ":root {"], ["dark", ':root[data-theme="dark"] {']] as const) {
    it(`${theme}: amber text on its background is at least 4.5 : 1`, () => {
      const b = block(start);
      expect(ratio(value(b, "--warning"), value(b, "--warning-bg"))).toBeGreaterThanOrEqual(4.5);
    });
  }
});
