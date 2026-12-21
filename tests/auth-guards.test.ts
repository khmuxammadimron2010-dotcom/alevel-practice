// Source-code guards for login and passwords (no database needed). They fail if someone later
// weakens the "must change password" rule or starts logging passwords.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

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

describe("the 'must change password' rule is enforced everywhere", () => {
  it("requireUser (used by requireStudent and requireAdmin) sends the user to /change-password", () => {
    const auth = read("lib/auth.ts");
    expect(auth).toMatch(/export async function requireUser[\s\S]*?mustChangePassword[\s\S]*?redirect\("\/change-password"\)/);
    expect(auth).toMatch(/export async function requireStudent[\s\S]*?await requireUser\(\)/);
    expect(auth).toMatch(/export async function requireAdmin[\s\S]*?await requireUser\(\)/);
  });

  it("only a few places read the user directly with getCurrentUser(); everything else uses the strict helpers", () => {
    const allowed = [
      "app/layout.tsx", // draws the top bar (hides the links while a change is pending)
      "app/page.tsx", // the home page only redirects (homePathFor knows about the forced change)
      "app/login/page.tsx",
      "app/register/page.tsx",
      "app/actions/password.ts", // the change-password action itself must work for a user who has to change it
    ];
    const users = [...sourceFiles("app"), ...sourceFiles("components")].filter((f) => /getCurrentUser\(\)/.test(read(f)));
    expect(users.filter((f) => !allowed.includes(f))).toEqual([]);
  });

  it("only the Change password and Waiting for approval pages skip the rules, and they still need a login", () => {
    const page = read("app/change-password/page.tsx");
    expect(page).toMatch(/requireLoggedIn\(\)/);
    expect(page).not.toMatch(/requireUser\(\)|requireStudent\(\)|requireAdmin\(\)/);
    // a teacher who is waiting / rejected / deactivated is sent to the waiting page from here too
    expect(page).toMatch(/isWaitingForApproval\(user\)\) redirect\("\/waiting-approval"\)/);
    const others = sourceFiles("app").filter((f) => /requireLoggedIn\(\)/.test(read(f)));
    expect(others.sort()).toEqual(["app/change-password/page.tsx", "app/waiting-approval/page.tsx"]);
  });
});

describe("only the teacher can reset, and passwords are never logged", () => {
  it("the reset action and the students page call requireAdmin", () => {
    expect(read("app/actions/students.ts")).toMatch(/requireAdmin\(\)/);
    // The students page is shared with teachers (who see only their own classes' students): it uses requireStaff, and only
    // the Hakimov gets the reset button.
    expect(read("app/admin/students/page.tsx")).toMatch(/requireStaff\(\)/);
    expect(read("app/admin/students/page.tsx")).toMatch(/staff\.role === "admin" && <td><ResetPasswordButton/);
  });

  it("the reset can only target students", () => {
    expect(read("lib/admin/password-reset.ts")).toMatch(/onlyRole: "student"/);
  });

  it("no password code writes to the console", () => {
    for (const file of ["lib/password-change.ts", "lib/admin/password-reset.ts", "app/actions/password.ts", "app/actions/students.ts", "lib/password.ts"]) {
      expect(read(file), file).not.toMatch(/console\./);
    }
  });

  it("no plain-text password column exists in any migration", () => {
    const migrations = fs.readdirSync(path.join(ROOT, "migrations")).map((f) => read(`migrations/${f}`)).join("\n");
    expect(migrations).not.toMatch(/(temp|plain|clear)[a-z_]*password\s+(text|varchar)/i);
  });
});
