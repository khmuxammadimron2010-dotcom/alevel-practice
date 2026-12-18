// Runs the Python tests of scripts/make_picture_mcq_pack.py (cropping, label matching, joining a question over two pages,
// answer-key parsing) on synthetic PDF pages. They need Python + PyMuPDF; without them this test says so and is skipped.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const candidates = process.platform === "win32" ? ["python", "py"] : ["python3", "python"];

function findPython(): string | null {
  for (const exe of candidates) {
    const r = spawnSync(exe, ["-I", "-c", "import pymupdf"], { encoding: "utf8" });
    if (r.status === 0) return exe;
  }
  return null;
}

const python = findPython();

describe("scripts/make_picture_mcq_pack.py (Python tests)", () => {
  it.skipIf(!python)(
    "passes its unit tests on synthetic pages",
    () => {
      const r = spawnSync(python as string, ["-I", path.join(ROOT, "tests", "python", "test_make_picture_mcq_pack.py")], { encoding: "utf8", cwd: ROOT });
      expect(`${r.stdout}${r.stderr}`).toMatch(/OK/);
      expect(r.status).toBe(0);
    },
    240_000,
  );
  if (!python) it("is skipped: Python with PyMuPDF was not found (pip install pymupdf)", () => undefined);
});
