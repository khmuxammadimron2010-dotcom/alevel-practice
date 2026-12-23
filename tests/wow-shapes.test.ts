// The pure part of the big animations (lib/wow/shapes.ts): the 3D shapes, which subject gets which, and who gets confetti.
import { describe, expect, it } from "vitest";
import { celebrationLevel, makeShape, rippleHeight, sceneForSubject, SHAPE_LABELS, shapeForSubject, type ShapeName } from "@/lib/wow/shapes";

const NAMES = Object.keys(SHAPE_LABELS) as ShapeName[];

describe("the particle shapes", () => {
  it.each(NAMES)("%s: real numbers, inside the stage, really 3D or wide, with some highlighted dots", (name) => {
    const { points, accent } = makeShape(name, 1500);
    expect(points.length).toBe(4500);
    expect(points.every((v) => Number.isFinite(v) && Math.abs(v) <= 1.25)).toBe(true);
    const spread = [0, 1, 2].map((k) => { const v = points.filter((_, i) => i % 3 === k); return Math.max(...v) - Math.min(...v); });
    expect(spread.filter((s) => s > 0.7).length).toBeGreaterThanOrEqual(2);
    const hot = accent.reduce((a, b) => a + b, 0);
    expect(hot).toBeGreaterThan(10);
    expect(hot).toBeLessThan(1500);
  });

  it("the same seed gives the same shape", () => {
    expect(makeShape("helix", 200)).toEqual(makeShape("helix", 200));
  });

  it("the maths ripple is highest in the middle and dies away", () => {
    expect(rippleHeight(0, 0)).toBeCloseTo(0.42);
    for (let r = 0.3; r < 1; r += 0.1) expect(Math.abs(rippleHeight(r, 1))).toBeLessThan(0.42 / (1 + 2.4 * r) + 1e-9);
  });
});

describe("which subject gets which shape", () => {
  it.each([["Biology", "helix"], ["Chemistry", "ring"], ["Physics", "atom"], ["Pure Mathematics", "wave"], ["Computer Science", "cube"], ["ICT", "cube"], ["English Language", "book"], ["Business", "globe"], ["Biochemistry", "helix"], ["Politics", "globe"]])("%s -> %s", (subject, shape) => {
    expect(shapeForSubject(subject)).toBe(shape);
  });
});

describe("which subject gets which card animation", () => {
  it("every subject the school may add has its own scene", () => {
    const scenes = ["Computer Science", "Biology", "Chemistry", "Physics", "Mathematics", "English Language", "Economics"].map(sceneForSubject);
    expect(scenes).toEqual(["bits", "dna", "lattice", "field", "graph", "letters", "market"]);
    expect(["Business", "Accounting"].map(sceneForSubject)).toEqual(["market", "market"]);
    expect(sceneForSubject("Geography")).toBe("ripple");
  });
});

describe("the celebration", () => {
  it("never celebrates a weak score, and gets bigger with the score", () => {
    expect([0, 49, 50, 69, 70, 89, 90, 100].map(celebrationLevel)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });
});
