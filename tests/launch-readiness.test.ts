// Launch files stay honest (no database, no network): every setting the code reads is documented, Railway is asked
// for ONE copy and the right health check, the ignore files really keep secrets and past papers out of an upload,
// and no document contains a real-looking secret. If someone adds an environment variable and forgets to
// document it, or weakens an ignore rule, this fails.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sourceFiles(rel));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(rel);
  }
  return out;
}

/** Every environment variable the app reads: process.env.NAME, and the names handed to required("NAME"). */
function variablesTheCodeReads(): string[] {
  const names = new Set<string>();
  const files = [...sourceFiles("app"), ...sourceFiles("lib"), ...sourceFiles("components"), "instrumentation.ts", "next.config.ts"];
  for (const f of files) {
    const text = read(f);
    for (const m of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)) names.add(m[1]);
    for (const m of text.matchAll(/required\("([A-Z][A-Z0-9_]+)"\)/g)) names.add(m[1]);
  }
  return [...names].sort();
}

// Set by Next.js / Railway themselves, never by the teacher.
const SET_BY_THE_PLATFORM = ["NODE_ENV", "NEXT_RUNTIME", "PORT"];

describe("every setting the code reads is documented", () => {
  const variables = variablesTheCodeReads().filter((v) => !SET_BY_THE_PLATFORM.includes(v));

  it("finds the settings (guards against scanning nothing)", () => {
    for (const expected of ["DATABASE_URL", "SESSION_SECRET", "STUDENT_ACCESS_CODE", "ADMIN_EMAIL", "ADMIN_PASSWORD", "ANTHROPIC_API_KEY", "AI_DAILY_TOKEN_CAP", "RUN_WORKER", "DB_POOL_MAX", "DATABASE_SSL", "COOKIE_SECURE", "MARKING_MODEL"]) {
      expect(variables, expected).toContain(expected);
    }
  });

  it("README.md lists every one of them", () => {
    const readme = read("README.md");
    expect(variables.filter((v) => !readme.includes(`\`${v}\``))).toEqual([]);
  });

  it("CLAUDE.md lists every one of them", () => {
    const claude = read("CLAUDE.md");
    expect(variables.filter((v) => !claude.includes(`\`${v}\``))).toEqual([]);
  });

  it(".env.example mentions every one of them (so a new .env starts complete)", () => {
    const example = read(".env.example");
    expect(variables.filter((v) => !example.includes(v))).toEqual([]);
  });

  it(".env.example holds no real values for secrets", () => {
    const example = read(".env.example");
    for (const secret of ["SESSION_SECRET", "ADMIN_PASSWORD", "ANTHROPIC_API_KEY", "STUDENT_ACCESS_CODE"]) {
      expect(example, secret).toMatch(new RegExp(`^${secret}=\\s*$`, "m")); // empty
    }
  });
});

describe("Railway settings: one instance and a health check", () => {
  const railway = JSON.parse(read("railway.json"));

  it("asks for exactly ONE running copy (the marking worker runs inside the server)", () => {
    expect(railway.deploy.numReplicas).toBe(1);
  });

  it("uses the health check the app really serves", () => {
    expect(railway.deploy.healthcheckPath).toBe("/api/health");
    expect(fs.existsSync(path.join(ROOT, "app/api/health/route.ts"))).toBe(true);
    expect(railway.deploy.healthcheckTimeout).toBeGreaterThanOrEqual(30);
  });

  it("does not contain any secret or address", () => {
    expect(JSON.stringify(railway)).not.toMatch(/postgres(ql)?:\/\/|sk-ant|password|secret/i);
  });

  it("the build and start commands Railway will use exist", () => {
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.scripts.build).toBe("next build");
    expect(pkg.scripts.start).toBe("next start");
    expect(pkg.engines.node).toBe(">=20.9");
    expect(read("README.md")).toContain("Node.js 20.9 or newer");
  });

  it("README explains the one-instance rule, the health check and the private DATABASE_URL reference", () => {
    const readme = read("README.md");
    expect(readme).toMatch(/Exactly ONE running copy/i);
    expect(readme).toContain("/api/health");
    expect(readme).toContain("${{Postgres.DATABASE_URL}}");
    expect(readme).toMatch(/verify/i); // the parts that could not be tested are marked
  });
});

// --- the ignore files ----------------------------------------------------------------------------------

/** A small gitignore-style matcher: enough for the patterns we use (names, *, trailing / for folders, # comments). */
function ignoredBy(patternsText: string, filePath: string): boolean {
  const parts = filePath.split("/");
  const patterns = patternsText.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && !l.startsWith("!"));
  return patterns.some((pattern) => {
    const folderOnly = pattern.endsWith("/");
    const bare = pattern.replace(/\/$/, "");
    const regex = new RegExp(`^${bare.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`);
    if (bare.includes("/")) return regex.test(filePath) || parts.some((_, i) => regex.test(parts.slice(0, i + 1).join("/")));
    // no slash: it may match any folder name on the way (then everything below it is ignored) or the file name itself
    return parts.some((part, i) => regex.test(part) && (!folderOnly || i < parts.length - 1));
  });
}

describe("what an upload can never contain", () => {
  const gitignore = read(".gitignore");
  const railwayignore = read(".railwayignore");
  const mustBeIgnored = [
    ".env",
    ".env.local",
    ".env.production",
    "node_modules/next/package.json",
    ".next/server/app/page.js",
    "Topical 2021-2025/9618_P1_Topical_Practice.html",
    "Topical 2021-2025/9618_P1_Chapter1_Questions.docx",
    "notes/9618_s21_Mark_Scheme.pdf",
    "anything.docx",
    "backups/alevel-all-2026-11-28T10-00-00.json",
    "alevel.dump",
    "alevel-release-20261128.zip",
    "load-test/results/summary.json",
    "server.log",
    ".DS_Store",
    "tsconfig.tsbuildinfo",
  ];
  const mustBeUploaded = ["app/page.tsx", "lib/db.ts", "package.json", "package-lock.json", "migrations/001_core.sql", "railway.json", "next.config.ts", "components/ProgressChart.tsx", "scripts/db-copy.mjs", "samples/physics-sample.csv"];

  it("the matcher used in this test behaves (so the checks below mean something)", () => {
    expect(ignoredBy("node_modules/\n*.docx\n.env\n", "app/page.tsx")).toBe(false);
    expect(ignoredBy("node_modules/\n", "node_modules/a/b.js")).toBe(true);
    expect(ignoredBy("*.docx\n", "x/y/z.docx")).toBe(true);
    expect(ignoredBy("Topical*/\n", "Topical 2021-2025/a.html")).toBe(true);
    expect(ignoredBy("Topical*/\n", "app/Topical.tsx")).toBe(false); // a FILE called Topical.tsx is not a folder
  });

  for (const [name, text] of [[".gitignore", gitignore], [".railwayignore", railwayignore]] as const) {
    it(`${name} keeps secrets, past papers, database copies and build output out`, () => {
      expect(mustBeIgnored.filter((f) => !ignoredBy(text, f))).toEqual([]);
    });

    it(`${name} still lets the real code through`, () => {
      expect(mustBeUploaded.filter((f) => ignoredBy(text, f))).toEqual([]);
    });
  }

  it("the real .env really is covered by both files (without reading it)", () => {
    expect(fs.existsSync(path.join(ROOT, ".env"))).toBe(true); // it exists on this Mac...
    expect(ignoredBy(gitignore, ".env")).toBe(true); // ...and neither file would ever upload it
    expect(ignoredBy(railwayignore, ".env")).toBe(true);
  });

  it("the past-paper folder really present in the project is covered", () => {
    const folders = fs.readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory() && /^Topical/i.test(e.name));
    for (const folder of folders) {
      expect(ignoredBy(railwayignore, `${folder.name}/x.html`), folder.name).toBe(true);
      expect(ignoredBy(gitignore, `${folder.name}/x.html`), folder.name).toBe(true);
    }
  });

  it("the README's upload step uses the ignore file and tells you what must NOT appear", () => {
    const readme = read("README.md");
    expect(readme).toContain("--exclude-from=.railwayignore");
    for (const word of [".env", "node_modules", "Topical 2021-2025", "backups"]) expect(readme).toContain(word);
  });
});

describe("the written launch material", () => {
  it("the checklist covers every item that was asked for", () => {
    const checklist = read("LAUNCH-CHECKLIST.md");
    for (const topic of [
      "monthly spending limit",
      "AI_DAILY_TOKEN_CAP",
      "SESSION_SECRET",
      "ADMIN_PASSWORD",
      "STUDENT_ACCESS_CODE",
      "reset the database password",
      "2 or 3 students",
      "marking queue",
      "api/health",
      "What to tell students",
      "If marking stops",
      "more classes",
      "copyrighted",
      "private",
    ]) {
      expect(checklist.toLowerCase(), topic).toContain(topic.toLowerCase());
    }
  });

  it("the load-test README explains the same thresholds the k6 script enforces", () => {
    const readme = read("load-test/README.md");
    const script = read("load-test/k6-load-test.js");
    expect(script).toContain('"p(95)<1000"');
    expect(script).toContain('"rate<0.01"');
    expect(readme).toMatch(/p\(95\) < 1000 ms/);
    expect(readme).toMatch(/http_req_failed < 1%/);
    expect(readme).toContain("RUN_WORKER=0");
    expect(readme).toMatch(/throwaway/i);
  });

  it("README documents moving content, backups, rollback, logs and updating", () => {
    const readme = read("README.md");
    for (const heading of ["Moving your classes, subjects and questions", "Updating the live site", "Rolling back", "Reading the logs", "Backups"]) {
      expect(readme, heading).toContain(heading);
    }
    expect(readme).toContain("scripts/db-export.mjs");
    expect(readme).toContain("scripts/db-import.mjs");
    expect(fs.existsSync(path.join(ROOT, "scripts/db-export.mjs"))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, "scripts/db-import.mjs"))).toBe(true);
  });

  it("no document or example contains a real-looking secret, key or database password", () => {
    for (const file of ["README.md", "LAUNCH-CHECKLIST.md", "load-test/README.md", ".env.example", "CLAUDE.md", "railway.json"]) {
      const text = read(file);
      expect(text, `${file}: an Anthropic key`).not.toMatch(/sk-ant-[A-Za-z0-9_-]{10,}/);
      // postgresql://user:password@host with a real-looking host and a password that is not a plain placeholder
      for (const m of text.matchAll(/postgres(?:ql)?:\/\/([^:\s/@]+):([^@\s/]+)@([^/\s:]+)/g)) {
        const [, , password, host] = m;
        const placeholder = /^(postgres|x|password|PASSWORD|\.{3}|<[^>]*>|pass|p)$/.test(password) || /^(localhost|127\.0\.0\.1|HOST|host|postgres\.railway\.internal)$/.test(host);
        expect(placeholder, `${file}: ${m[0]}`).toBe(true);
      }
      expect(text, `${file}: a long hex secret`).not.toMatch(/\b[0-9a-f]{64}\b/);
    }
  });

  it("migrations are numbered one after another with no gaps or repeats (so the live database applies them in order)", () => {
    const files = fs.readdirSync(path.join(ROOT, "migrations")).filter((f) => f.endsWith(".sql")).sort();
    // Two files were both numbered 024 by accident and both already ran on the live database; they have different names, so the
    // runner applies both. That one repeat is allowed; nothing else is.
    const numbers = files.map((f) => f.slice(0, 3));
    const repeats = numbers.filter((n, i) => numbers.indexOf(n) !== i);
    expect(repeats).toEqual(["024"]);
    const distinct = [...new Set(numbers)];
    distinct.forEach((n, i) => expect(n, n).toBe(String(i + 1).padStart(3, "0")));
    expect(files.length).toBeGreaterThanOrEqual(11);
  });
});
