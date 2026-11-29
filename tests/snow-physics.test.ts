// Pure physics of the wind-reactive snow field (lib/snow-physics.ts). No browser, no canvas.
import { describe, expect, it } from "vitest";
import { applyPointer, createFlakes, flakeCountFor, stepFlakes, type Flake } from "../lib/snow-physics";

// Deterministic seeded random numbers (mulberry32).
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const W = 800;
const H = 600;
const finite = (f: Flake) => Object.values(f).every((v) => Number.isFinite(v));

function flake(over: Partial<Flake> = {}): Flake {
  return { x: 100, y: 100, size: 10, speed: 50, sway: 0, phase: 0, vx: 0, rot: 0, spin: 0, ...over };
}

describe("flakeCountFor", () => {
  it("is about width*height/14000, clamped to 40..140", () => {
    expect(flakeCountFor(100, 100, false)).toBe(40);
    expect(flakeCountFor(5000, 3000, false)).toBe(140);
    const mid = flakeCountFor(1000, 1000, false); // ~71
    expect(mid).toBeGreaterThanOrEqual(65);
    expect(mid).toBeLessThanOrEqual(78);
  });
  it("narrow screens get about half, never below 25", () => {
    const wide = flakeCountFor(1000, 1000, false);
    const narrow = flakeCountFor(1000, 1000, true);
    expect(narrow).toBeLessThan(wide);
    expect(Math.abs(narrow - wide / 2)).toBeLessThanOrEqual(3);
    expect(flakeCountFor(100, 100, true)).toBe(25);
    expect(flakeCountFor(0, 0, true)).toBeGreaterThanOrEqual(25);
  });
});

describe("createFlakes", () => {
  const flakes = createFlakes(100, W, H, seeded(1));
  it("makes the requested number, all finite", () => {
    expect(flakes).toHaveLength(100);
    expect(flakes.every(finite)).toBe(true);
    expect(createFlakes(0, W, H, seeded(1))).toEqual([]);
  });
  it("sizes 5..16 and speeds 25..80 px/s", () => {
    for (const f of flakes) {
      expect(f.size).toBeGreaterThanOrEqual(5);
      expect(f.size).toBeLessThanOrEqual(16);
      expect(f.speed).toBeGreaterThanOrEqual(25);
      expect(f.speed).toBeLessThanOrEqual(80);
    }
  });
  it("bigger flakes are not slower than smaller ones", () => {
    const sorted = [...flakes].sort((a, b) => a.size - b.size);
    const small = sorted.slice(0, 25).reduce((s, f) => s + f.speed, 0) / 25;
    const big = sorted.slice(-25).reduce((s, f) => s + f.speed, 0) / 25;
    expect(big).toBeGreaterThan(small);
  });
  it("starts inside the box and is repeatable for the same seed", () => {
    for (const f of flakes) {
      expect(f.x).toBeGreaterThanOrEqual(0);
      expect(f.x).toBeLessThanOrEqual(W);
      expect(f.y).toBeGreaterThanOrEqual(0);
      expect(f.y).toBeLessThanOrEqual(H);
    }
    expect(createFlakes(100, W, H, seeded(1))).toEqual(flakes);
    expect(createFlakes(100, W, H, seeded(2))).not.toEqual(flakes);
  });
});

describe("stepFlakes", () => {
  it("falls by speed * dt", () => {
    const f = flake({ y: 100, speed: 50 });
    stepFlakes([f], 0.02, W, H, 0);
    expect(f.y).toBeCloseTo(101, 5);
  });
  it("a flake leaving the bottom re-enters at the top", () => {
    // a flake wraps once it is fully below the bottom edge (y - size > height), then restarts just above the top
    const f = flake({ y: H + 10 + 0.1, speed: 80, size: 10 });
    stepFlakes([f], 0.05, W, H, 0);
    expect(f.y).toBeLessThan(H / 2);
    expect(f.y).toBeGreaterThanOrEqual(-20);
  });
  it("wraps left and right", () => {
    // the wrap happens beyond a margin of two flake sizes
    const l = flake({ x: -19.9, vx: -400, size: 10 });
    const r = flake({ x: W + 19.9, vx: 400, size: 10 });
    stepFlakes([l, r], 0.05, W, H, 0);
    expect(l.x).toBeGreaterThan(W / 2);
    expect(r.x).toBeLessThan(W / 2);
  });
  it("vx decays toward 0 without changing sign", () => {
    const f = flake({ vx: 200 });
    let prev = f.vx;
    for (let i = 0; i < 60; i++) {
      stepFlakes([f], 1 / 60, 1e6, H, 0);
      expect(Math.abs(f.vx)).toBeLessThanOrEqual(Math.abs(prev) + 1e-9);
      expect(f.vx).toBeGreaterThanOrEqual(0);
      prev = f.vx;
    }
    expect(f.vx).toBeLessThan(100);
    const g = flake({ vx: -200 });
    stepFlakes([g], 0.05, 1e6, H, 0);
    expect(g.vx).toBeGreaterThan(-200);
    expect(g.vx).toBeLessThanOrEqual(0);
  });
  it("clamps a huge dt to 0.05 and never produces NaN", () => {
    const a = flake();
    const b = flake();
    stepFlakes([a], 0.05, W, H, 3);
    stepFlakes([b], 1000, W, H, 3);
    expect(b).toEqual(a);
    const c = flake();
    stepFlakes([c], 0, W, H, 0);
    stepFlakes([c], -1, W, H, 0);
    expect(finite(c)).toBe(true);
  });
});

describe("applyPointer", () => {
  it("only flakes inside the radius are changed", () => {
    const inside = flake({ x: 110, y: 100 });
    const outside = flake({ x: 400, y: 400 });
    const before = { ...outside };
    applyPointer([inside, outside], 100, 100, 300, 0, 120);
    expect(inside.vx).toBeGreaterThan(0);
    expect(outside).toEqual(before);
  });
  it("direction follows the pointer velocity", () => {
    const a = flake({ x: 110 });
    const b = flake({ x: 110 });
    applyPointer([a], 100, 100, 200, 0, 120);
    applyPointer([b], 100, 100, -200, 0, 120);
    expect(a.vx).toBeGreaterThan(0);
    expect(b.vx).toBeLessThan(0);
  });
  it("nearer flakes get a stronger push (falloff squared)", () => {
    const near = flake({ x: 105 });
    const far = flake({ x: 190 });
    applyPointer([near, far], 100, 100, 100, 0, 120);
    expect(near.vx).toBeGreaterThan(far.vx);
    expect(far.vx).toBeGreaterThan(0);
    const exact = flake({ x: 100, y: 100 });
    applyPointer([exact], 100, 100, 100, 0, 120);
    expect(exact.vx).toBeCloseTo(60, 3); // pvx * 1 * 0.6
  });
  it("|vx| is clamped to 400", () => {
    const f = flake({ x: 100, y: 100 });
    applyPointer([f], 100, 100, 100000, 0, 120);
    expect(f.vx).toBe(400);
    const g = flake({ x: 100, y: 100 });
    applyPointer([g], 100, 100, -100000, 0, 120);
    expect(g.vx).toBe(-400);
  });
  it("zero pointer velocity changes no vx", () => {
    const f = flake({ x: 105 });
    applyPointer([f], 100, 100, 0, 0, 120);
    expect(f.vx).toBe(0);
  });
  it("radius 0 is safe (no NaN, nothing moves sideways)", () => {
    const f = flake({ x: 100, y: 100 });
    const g = flake({ x: 101, y: 100 });
    applyPointer([f, g], 100, 100, 300, 300, 0);
    expect(finite(f)).toBe(true);
    expect(finite(g)).toBe(true);
    expect(g.vx).toBe(0);
  });
});

describe("soak", () => {
  it("10,000 steps with wind keep every flake finite and inside the wrap bounds", () => {
    const rand = seeded(7);
    const flakes = createFlakes(120, W, H, rand);
    for (let i = 0; i < 10000; i++) {
      if (i % 7 === 0) applyPointer(flakes, rand() * W, rand() * H, (rand() - 0.5) * 3000, (rand() - 0.5) * 3000, 150);
      stepFlakes(flakes, 1 / 60 + (i % 13 === 0 ? 0.5 : 0), W, H, i / 60);
      if (i % 500 === 0) {
        for (const f of flakes) {
          expect(finite(f)).toBe(true);
          expect(Math.abs(f.vx)).toBeLessThanOrEqual(400 + 1e-9);
        }
      }
    }
    for (const f of flakes) {
      expect(finite(f)).toBe(true);
      expect(f.x).toBeGreaterThanOrEqual(-f.size * 2 - 1);
      expect(f.x).toBeLessThanOrEqual(W + f.size * 2 + 1);
      expect(f.y).toBeGreaterThanOrEqual(-f.size - 1);
      expect(f.y).toBeLessThanOrEqual(H + f.size + 40);
    }
  });
});
