// The marking scheme must NEVER reach a student or the browser (see CLAUDE.md).
// These tests scan the source code and fail if the rules are broken, so a future
// change can't leak the scheme by accident.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");

/** All .ts/.tsx files under a folder (relative paths with forward slashes). */
function sourceFiles(dir: string): string[] {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sourceFiles(rel));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(rel);
  }
  return out;
}

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// Everything that ships as app code (tests and migrations are not app code).
const appFiles = [...sourceFiles("app"), ...sourceFiles("lib"), ...sourceFiles("components"), "instrumentation.ts"].filter(
  (f) => fs.existsSync(path.join(ROOT, f)),
);

const ALLOWED_FOR_SCHEME = ["lib/admin/", "lib/marking/"];

describe("marking scheme never reaches students", () => {
  it("finds the source files (guards against this test scanning nothing)", () => {
    expect(appFiles.length).toBeGreaterThan(10);
    expect(appFiles).toContain("lib/admin/questions.ts");
  });

  it("only lib/admin/ and lib/marking/ mention the mark_schemes table", () => {
    const offenders = appFiles.filter((f) => /mark_schemes/i.test(read(f)) && !ALLOWED_FOR_SCHEME.some((p) => f.startsWith(p)));
    expect(offenders).toEqual([]);
  });

  it("lib/student/ never imports admin or marking code (which could pass the scheme on)", () => {
    const offenders = sourceFiles("lib/student").filter((f) => /from\s+["'](@\/lib\/(admin|marking)|\.\.\/(admin|marking))/.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("no scheme column name appears in student-side code", () => {
    // points / correct_option / accepted_answers only exist in the scheme table.
    const studentSide = [...sourceFiles("lib/student"), "app/dashboard/page.tsx"].filter((f) => fs.existsSync(path.join(ROOT, f)));
    const offenders = studentSide.filter((f) => /correct_option|accepted_answers/.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("the fill_blank / match scheme columns (blanks, pairs) appear in no student-side code", () => {
    const studentSide = [...sourceFiles("lib/student"), "app/dashboard/page.tsx"].filter((f) => fs.existsSync(path.join(ROOT, f)));
    expect(studentSide.filter((f) => NEW_SCHEME_COLUMNS.test(read(f)))).toEqual([]);
  });

  it("every app file that imports lib/admin calls requireAdmin()", () => {
    const importers = appFiles.filter((f) => f.startsWith("app/") && /from\s+["']@\/lib\/admin/.test(read(f)));
    expect(importers.length).toBeGreaterThan(0);
    // Client components receive data only via props from an admin page, so they don't import lib/admin.
    const offenders = importers.filter((f) => !/requireAdmin|requireStaff/.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("every admin page and route calls requireAdmin()", () => {
    const entries = sourceFiles("app/admin").filter((f) => /\/(page\.tsx|route\.ts)$/.test(f));
    expect(entries.length).toBeGreaterThan(3);
    const offenders = entries.filter((f) => !/requireAdmin|requireStaff/.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("client components never import server-side admin code", () => {
    const clientFiles = appFiles.filter((f) => /^\s*["']use client["']/.test(read(f)));
    expect(clientFiles.length).toBeGreaterThan(0);
    const offenders = clientFiles.filter((f) => /from\s+["']@\/lib\/(admin|marking|db)/.test(read(f)));
    expect(offenders).toEqual([]);
  });
});

// --- phase 3: the student pages, actions and components ------------------------------------

/** Columns that hold teacher-only information (phase 4 review reason, phase 5 override audit trail). */
// The scheme columns of the fill_blank / match types (migration 014): mark_schemes.blanks and mark_schemes.pairs, and the types that
// carry them. (questions.items and questions.blank_count are student-safe on purpose; a student only sees how many blanks there are.)
const NEW_SCHEME_COLUMNS = /\.(blanks|pairs)\b|\b(blanks|pairs)\s*:|BlankScheme|PairScheme/;
const TEACHER_ONLY_COLUMNS = /review_reason|reviewReason|original_mark|original_feedback|original_marked_by|originalMark|originalFeedback|overridden_|overriddenAt|reviewed_by|reviewed_at|reviewedAt|checked_by|checked_at|checkedBy|checkedAt|teacher_subjects/;

/** Everything a student's browser can reach: student pages, student actions, the shared chart. */
const studentSideFiles = [
  ...sourceFiles("lib/student"),
  ...sourceFiles("app/dashboard"),
  ...sourceFiles("app/subjects"),
  ...sourceFiles("app/test"),
  ...sourceFiles("app/history"),
  ...sourceFiles("app/profile"),
  ...sourceFiles("app/books"),
  "lib/books-subjects.ts",
  "lib/books-reader.ts",
  ...sourceFiles("app/api/attempts"),
  ...sourceFiles("app/api/question-images"),
  ...sourceFiles("components"),
  "app/actions/attempts.ts",
  "app/actions/profile.ts",
  "lib/progress.ts",
  "lib/question-parts.ts", // the test page's per-part answer boxes (client-safe; reads only the question text and the student's answer)
];

describe("student pages and actions (phase 3) never touch the scheme", () => {
  it("finds the student files (guards against this test scanning nothing)", () => {
    expect(studentSideFiles).toContain("lib/student/attempts.ts");
    expect(studentSideFiles).toContain("app/test/[attemptId]/TestForm.tsx");
    expect(studentSideFiles).toContain("app/test/[attemptId]/results/page.tsx");
    expect(studentSideFiles).toContain("app/actions/attempts.ts");
    expect(studentSideFiles).toContain("components/ProgressChart.tsx");
    expect(studentSideFiles).toContain("app/api/question-images/[id]/route.ts");
    expect(studentSideFiles).toContain("lib/student/question-images.ts");
    expect(studentSideFiles.length).toBeGreaterThan(12);
  });

  it("no student-side file mentions the scheme table or any scheme column", () => {
    // mark_schemes / correct_option / accepted_answers live only in the scheme table;
    // awarded_points holds scheme wording. None may appear in anything a student can reach.
    const offenders = studentSideFiles.filter((f) =>
      /mark_schemes|correct_option|accepted_answers|awarded_points|correctOption|acceptedAnswers|image_type/i.test(read(f)),
    );
    expect(offenders).toEqual([]);
    // ...and neither the new scheme columns of fill_blank / match.
    expect(studentSideFiles.filter((f) => NEW_SCHEME_COLUMNS.test(read(f)))).toEqual([]);
  });

  it("no student-side file mentions the teacher-only review columns (phase 5)", () => {
    // The AI's reasons and the audit trail of overrides (original mark/feedback, who, when) are for the teacher only.
    const offenders = studentSideFiles.filter((f) => TEACHER_ONLY_COLUMNS.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("student-side files never import lib/admin", () => {
    const offenders = studentSideFiles.filter((f) => /from\s+["'](@\/lib\/admin|\.\.\/admin)/.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("only the Finish action may import lib/marking (the code that marks; it returns just a status)", () => {
    const importers = appFiles.filter((f) => f.startsWith("app/") && /from\s+["']@\/lib\/marking\//.test(read(f)));
    expect(importers).toEqual(["app/actions/attempts.ts"]);
    // ...and nothing in lib/marking/finish.ts hands scheme values back to the caller.
    const finish = read("lib/marking/finish.ts");
    expect(finish).toMatch(/result: "finished"/);
    expect(finish).not.toMatch(/return\s*\{[^}]*(correct_option|accepted_answers)/);
  });

  it("every student page, route and action finds out WHO is calling", () => {
    const entries = studentSideFiles.filter((f) => /(^|\/)(page\.tsx|route\.ts)$/.test(f) || f === "app/actions/attempts.ts" || f === "app/actions/profile.ts");
    expect(entries.length).toBeGreaterThanOrEqual(7);
    const offenders = entries.filter((f) => !/requireStudent|requireUser|getCurrentUser|getActiveUser/.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("every student query is tied to the logged-in student", () => {
    // Each query in lib/student/attempts.ts that reads or changes an attempt must mention the user.
    const source = read("lib/student/attempts.ts");
    expect((source.match(/user_id\s*=\s*\$/g) ?? []).length).toBeGreaterThanOrEqual(7);
  });
});

// --- phase 4: the AI marking code ---------------------------------------------------------------

describe("AI marking (phase 4) stays inside lib/marking and keeps secrets out of the logs", () => {
  it("only lib/marking/ may use the Anthropic SDK (what it sends out never comes from, or goes to, a browser)", () => {
    const users = appFiles.filter((f) => /@anthropic-ai\/sdk/.test(read(f)));
    expect(users.length).toBeGreaterThan(0);
    expect(users.filter((f) => !f.startsWith("lib/marking/"))).toEqual([]);
  });

  it("the marking code never prints a student's answer, the question or the API key to the log", () => {
    const files = sourceFiles("lib/marking");
    expect(files).toContain("lib/marking/worker.ts");
    for (const f of files) {
      const logLines = read(f).split("\n").filter((line) => /console\.(log|warn|error|info|debug)/.test(line));
      for (const line of logLines) expect(line, `${f}: ${line.trim()}`).not.toMatch(/answerText|questionText|apiKey|schemePoints|process\.env|env\.anthropicApiKey/);
    }
  });

  it("the public health check shows only a one-word marking state", () => {
    const health = read("app/api/health/route.ts");
    expect(health).toMatch(/getMarkingState\(\)\.mode/);
    expect(health).not.toMatch(/\.reason/);
  });
});

// --- phase 5: the teacher tools -----------------------------------------------------------------------------
// Everything below is admin only. (teacher-db.test.ts also CALLS every admin page and action as a student.)

/** The files that serve the teacher: admin pages and routes, admin actions. */
const adminPageFiles = sourceFiles("app/admin").filter((f) => /\/(page\.tsx|route\.ts)$/.test(f));
const adminActionFiles = ["classes", "questions", "review", "students", "subjects", "teachers", "topical", "personalize", "avatars", "books", "question-retire", "photo-drafts", "checking"].map((n) => `app/actions/${n}.ts`);

/** Every `export async function` / `export default async function` in a file, with the code that starts its body. */
function exportedFunctions(source: string): { name: string; afterStart: string }[] {
  const found: { name: string; afterStart: string }[] = [];
  const pattern = /export\s+(?:default\s+)?async\s+function\s+(\w+)/g;
  for (let m = pattern.exec(source); m; m = pattern.exec(source)) found.push({ name: m[1], afterStart: source.slice(m.index) });
  return found;
}

describe("teacher tools (phase 5) are admin only", () => {
  it("finds the new pages, actions and query files (guards against scanning nothing)", () => {
    for (const f of [
      "app/admin/page.tsx",
      "app/admin/classes/[id]/page.tsx",
      "app/admin/students/[id]/page.tsx",
      "app/admin/review/page.tsx",
      "app/admin/attempts/[id]/page.tsx",
      "app/admin/classes/[id]/export/route.ts",
      "app/admin/classes/[id]/print/page.tsx",
      "app/admin/students/[id]/export/route.ts",
      "app/admin/check/page.tsx",
      "app/admin/check/[attemptId]/page.tsx",
    ]) {
      expect(adminPageFiles, f).toContain(f);
    }
    for (const f of ["app/actions/review.ts", "app/actions/students.ts", "app/actions/checking.ts"]) expect(adminActionFiles, f).toContain(f);
    for (const f of ["lib/admin/dashboard.ts", "lib/admin/class-results.ts", "lib/admin/student-detail.ts", "lib/admin/review.ts"]) {
      expect(appFiles, f).toContain(f);
    }
  });

  it("every admin page and route calls requireAdmin() as its FIRST await", () => {
    for (const f of adminPageFiles) {
      const functions = exportedFunctions(read(f));
      expect(functions.length, f).toBeGreaterThan(0);
      for (const fn of functions) {
        const first = fn.afterStart.search(/\bawait\b/);
        expect(/^await (requireAdmin|requireStaff)\(\)/.test(fn.afterStart.slice(first)), `${f} ${fn.name}`).toBe(true);
      }
    }
  });

  it("every admin server action calls requireAdmin() as its FIRST await", () => {
    for (const f of adminActionFiles) {
      const functions = exportedFunctions(read(f));
      expect(functions.length, f).toBeGreaterThan(0);
      for (const fn of functions) {
        const first = fn.afterStart.search(/\bawait\b/);
        expect(/^await (requireAdmin|requireStaff)\(\)/.test(fn.afterStart.slice(first)), `${f} ${fn.name}`).toBe(true);
      }
    }
  });

  it("no admin action file or page uses the 'soft' helpers (getActiveUser / getCurrentUser) that let a student through", () => {
    const offenders = [...adminPageFiles, ...adminActionFiles].filter((f) => /getActiveUser|getCurrentUser|requireStudent/.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("the new teacher pages and actions are never imported by student-side code", () => {
    const teacherModules = /lib\/admin\/(dashboard|class-results|student-detail|review|checking)|app\/actions\/(review|students|checking|teachers)|app\/admin\/|AnswerView/;
    const offenders = studentSideFiles.filter((f) => teacherModules.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("only teacher code (lib/admin/, lib/marking/ and the guarded app/admin/ pages) mentions the teacher-only review columns", () => {
    // app/admin/ is allowed because the pages there show these to the teacher; the test above proves each one calls requireAdmin first.
    const allowed = [...ALLOWED_FOR_SCHEME, "app/admin/"];
    const offenders = appFiles.filter((f) => TEACHER_ONLY_COLUMNS.test(read(f)) && !allowed.some((p) => f.startsWith(p)));
    expect(offenders).toEqual([]);
  });

  it("client components of the teacher tools only call actions: no database, admin or marking imports", () => {
    const clients = adminPageFiles.length > 0 ? sourceFiles("app/admin").filter((f) => /^\s*["']use client["']/.test(read(f))) : [];
    expect(clients).toContain("app/admin/attempts/[id]/OverrideForm.tsx");
    expect(clients).toContain("app/admin/students/[id]/MoveClassForm.tsx");
    expect(clients).toContain("app/admin/review/BulkKeepForm.tsx");
    expect(clients).toContain("app/admin/classes/[id]/print/PrintButton.tsx");
    expect(clients.filter((f) => /from\s+["']@\/lib\/(admin|marking|db)/.test(read(f)))).toEqual([]);
  });

  it("the AI worker's save refuses answers a teacher has changed", () => {
    const queue = read("lib/marking/queue.ts");
    expect(queue).toMatch(/mark IS NULL AND overridden_at IS NULL/);
  });

  it("the official marking scheme is only ever read by the teacher's attempt page through lib/admin", () => {
    const page = read("app/admin/attempts/[id]/page.tsx");
    expect(page).toMatch(/from\s+["']@\/lib\/admin\/review["']/);
    expect(page).not.toMatch(/mark_schemes/); // the table itself is only named inside lib/admin/
  });
});

// ---- teacher accounts and Google sign-in (added with the teacher roles) ----------------------------------------------------------------

describe("teacher accounts and Google sign-in: the scheme still never reaches students, and the guards are used where they should be", () => {
  const SCHEME_WORDS = /mark_schemes|correct_option|accepted_answers|awarded_points|review_reason|original_mark|original_feedback/;

  it("the new account pages, the Google code and the teacher-account code never touch the marking scheme or the review columns", () => {
    const newFiles = [
      "app/register/page.tsx", "app/register/RegisterForm.tsx", "app/login/page.tsx", "app/login/LoginForm.tsx",
      "app/waiting-approval/page.tsx", "app/actions/auth.ts", "app/actions/google.ts", "app/auth/google/callback/route.ts",
      "lib/registration.ts", "lib/google/oauth.ts", "lib/google/complete.ts", "lib/google/keys.ts",
      "lib/admin/teachers.ts", "app/admin/teachers/page.tsx", "app/admin/teachers/TeacherForms.tsx",
      "app/admin/TeacherHome.tsx", "app/actions/teachers.ts",
    ];
    for (const f of newFiles) {
      expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
      expect(read(f), f).not.toMatch(SCHEME_WORDS);
    }
  });

  it("only the Hakimov may use the admin-only files, and only these shared files accept an approved teacher (requireStaff)", () => {
    const staffShared = [
      "app/actions/ai-suggest.ts", "app/actions/books.ts", "app/actions/checking.ts", "app/actions/questions.ts", "app/actions/review.ts", "app/admin/TeacherHome.tsx", "app/admin/page.tsx", "app/admin/attempts/[id]/page.tsx",
      "app/admin/classes/[id]/page.tsx", "app/admin/classes/[id]/export/route.ts", "app/admin/classes/[id]/print/page.tsx", "app/admin/classes/page.tsx", "app/admin/questions/[id]/edit/page.tsx",
      "app/admin/questions/[id]/scheme-image/route.ts", "app/admin/questions/new/page.tsx", "app/admin/questions/page.tsx",
      "app/admin/questions/template/route.ts", "app/admin/questions/upload/page.tsx", "app/admin/review/page.tsx",
      "app/admin/students/[id]/export/route.ts", "app/admin/students/[id]/page.tsx", "app/admin/students/page.tsx",
      "app/admin/check/page.tsx", "app/admin/check/[attemptId]/page.tsx", "app/admin/live/page.tsx", "app/admin/live/data/route.ts",
      "app/admin/books/page.tsx", "app/admin/books/new/page.tsx", "app/admin/books/[id]/edit/page.tsx", "app/admin/books/upload/route.ts",
    ].sort();
    const usingStaff = sourceFiles("app").filter((f) => /\brequireStaff\(\)/.test(read(f))).sort();
    expect(usingStaff).toEqual(staffShared);

    // Everything that creates, renames, approves, resets or imports stays Main-Admin-only.
    const adminOnly = [
      "app/actions/classes.ts", "app/actions/subjects.ts", "app/actions/students.ts", "app/actions/teachers.ts", "app/actions/topical.ts", "app/actions/question-owners.ts", "app/actions/question-retire.ts",
      "app/admin/subjects/page.tsx", "app/admin/teachers/page.tsx", "app/admin/questions/import-pack/page.tsx", "app/admin/questions/import-pack/upload/route.ts",
      "app/admin/questions/import-picture-mcq/page.tsx", "app/admin/questions/import-picture-mcq/upload/route.ts",
      "app/admin/questions/text-versions/page.tsx", "app/admin/questions/text-versions/upload/route.ts", "app/admin/questions/photos/page.tsx",
      "app/admin/questions/photos/check/page.tsx", "app/admin/questions/photos/read/route.ts", "app/admin/questions/photos/download/route.ts", "app/actions/photo-drafts.ts",
      "app/actions/personalize.ts", "app/admin/personalize/page.tsx", "app/admin/personalize/upload/route.ts", "app/actions/avatars.ts",
    ];
    for (const f of adminOnly) {
      expect(read(f), f).toMatch(/\brequireAdmin\(\)/);
      expect(read(f), f).not.toMatch(/\brequireStaff\(\)/);
    }
  });

  it("nothing limits a teacher by class any more: no scope code, and the old teacher_classes table is not used by any app code", () => {
    const files = [...sourceFiles("app"), ...sourceFiles("lib"), ...sourceFiles("components")];
    expect(files.filter((f) => /teacher_classes|StaffScope|ALL_CLASSES|\bscope:\s*(staff|user)\./.test(read(f)))).toEqual([]);
    expect(fs.existsSync(path.join(ROOT, "lib/admin/scope.ts"))).toBe(false);
    // and the role is never taken from the browser: no file reads a role / status field from a form or the URL
    const readsRoleFromBrowser = files.filter((f) => /(formData|params|searchParams)[^;\n]*\.(get\()?["']?(role|teacher_status|status|is_admin)["']?/.test(read(f)) && !/accountType/.test(read(f)));
    expect(readsRoleFromBrowser).toEqual([]);
  });

  it("student-side code (lib/student and the student pages) never imports the teacher / admin code", () => {
    const studentSide = [...sourceFiles("lib/student"), "app/dashboard/page.tsx", "app/history/page.tsx", "app/subjects/[id]/page.tsx", "app/test/[attemptId]/page.tsx", "app/test/[attemptId]/results/page.tsx"]
      .filter((f) => fs.existsSync(path.join(ROOT, f)));
    const offenders = studentSide.filter((f) => /lib\/admin|lib\/marking|lib\/google/.test(read(f)));
    expect(offenders).toEqual([]);
  });
});

// ---- teachers check the tests ------------------------------------------------------------------------------------------

describe("teacher checking: the answer key stays with staff", () => {
  it("the shared answer display loads nothing itself and only the guarded staff pages use it", () => {
    const view = read("app/admin/AnswerView.tsx");
    expect(view).not.toMatch(/from\s+["'](@\/lib\/(admin|marking|db)|\.\.\/)/);
    expect(view).not.toMatch(/^\s*["']use client["']/);
    const users = appFiles.filter((f) => /import[^;]*from\s+["'][^"']*AnswerView["']/.test(read(f))).sort();
    expect(users).toEqual(["app/admin/attempts/[id]/page.tsx", "app/admin/check/[attemptId]/page.tsx"]);
    for (const f of users) expect(read(f), f).toMatch(/await requireStaff\(\)/);
  });

  it("pages may ask whether teachers check, and that file passes on nothing but the yes / no", () => {
    expect(read("lib/teacher-checking.ts").match(/^export .*$/gm)).toEqual(['export { teachersMarkEverything } from "./marking/mode";']);
    expect(read("lib/marking/mode.ts")).not.toMatch(/^import /m);
  });

  it("the check form only calls the actions, and the actions hold no SQL", () => {
    expect(read("app/admin/check/[attemptId]/CheckForm.tsx")).not.toMatch(/@\/lib\//);
    expect(read("app/actions/checking.ts")).not.toMatch(/\b(SELECT|UPDATE|INSERT|DELETE)\b/);
  });
});
