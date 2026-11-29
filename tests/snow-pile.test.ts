// Pure snow-pile maths (lib/snow-physics.ts): createPile, resizePile, pileHeightAt, shouldLand, landOnPile, settlePile.
import { describe, expect, it } from "vitest";
import { createPile, landOnPile, pileHeightAt, resizePile, settlePile, shouldLand } from "../lib/snow-physics";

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
const sum = (a: Float32Array) => a.reduce((s, v) => s + v, 0);

describe("createPile / resizePile", () => {
  it("makes ceil(width/cell) empty columns", () => {
    const p = createPile(1280);
    expect(p.cell).toBe(6);
    expect(p.heights.length).toBe(214);
    expect(sum(p.heights)).toBe(0);
    expect(createPile(100, 10).heights.length).toBe(10);
    expect(createPile(0).heights.length).toBe(1);
  });
  it("keeps the shape when resized and never gives NaN", () => {
    const p = createPile(600);
    for (let i = 0; i < p.heights.length; i++) p.heights[i] = i < 50 ? 10 : 0;
    const big = resizePile(p, 1200);
    expect(big.heights.length).toBe(200);
    expect(big.heights[10]).toBeCloseTo(10, 3);
    expect(big.heights[190]).toBeCloseTo(0, 3);
    const small = resizePile(p, 30);
    expect(small.heights.length).toBe(5);
    for (const w of [0, 1, 5, 6, 7, NaN]) {
      for (const v of resizePile(p, w).heights) expect(Number.isFinite(v)).toBe(true);
    }
  });
});

describe("pileHeightAt", () => {
  const p = createPile(60, 6); // 10 columns
  p.heights[2] = 4;
  p.heights[3] = 8;
  it("is exact at column centres and linear between", () => {
    expect(pileHeightAt(p, 2.5 * 6)).toBeCloseTo(4, 5);
    expect(pileHeightAt(p, 3.5 * 6)).toBeCloseTo(8, 5);
    expect(pileHeightAt(p, 3 * 6)).toBeCloseTo(6, 5);
  });
  it("clamps outside the range", () => {
    p.heights[0] = 3;
    p.heights[9] = 5;
    expect(pileHeightAt(p, -100)).toBe(3);
    expect(pileHeightAt(p, 10000)).toBe(5);
    expect(pileHeightAt(p, NaN)).toBe(0);
  });
});

describe("shouldLand", () => {
  it("lands exactly when flakeY + size*0.4 >= baseline - pileHeight", () => {
    expect(shouldLand(90, 10, 100, 0)).toBe(false); // 94 < 100
    expect(shouldLand(96, 10, 100, 0)).toBe(true); // 100 >= 100 (boundary)
    expect(shouldLand(90, 10, 100, 10)).toBe(true); // 94 >= 90
    expect(shouldLand(85, 10, 100, 10)).toBe(false); // 89 < 90
  });
});

describe("landOnPile", () => {
  it("adds size*0.5 with the centre column getting most", () => {
    const p = createPile(120);
    landOnPile(p, 60, 10, 16); // column 10
    const h = p.heights;
    expect(sum(h)).toBeCloseTo(5, 4);
    expect(h[10]).toBeGreaterThan(h[9]);
    expect(h[9]).toBeCloseTo(h[11], 5);
    expect(h[9]).toBeGreaterThan(h[8]);
    expect(h[7]).toBe(0);
    expect(h[13]).toBe(0);
  });
  it("clamps to maxHeight and ignores x outside safely", () => {
    const p = createPile(60);
    for (let i = 0; i < 100; i++) landOnPile(p, 30, 16, 16);
    expect(Math.max(...p.heights)).toBeLessThanOrEqual(16);
    const before = sum(p.heights);
    for (const x of [-5, 60, 1e9, NaN, Infinity]) landOnPile(p, x, 10, 16);
    expect(sum(p.heights)).toBe(before);
    landOnPile(p, 0, 10, 16); // edge column: no crash
    landOnPile(p, 59.9, 10, 16);
  });
});

describe("settlePile", () => {
  it("conserves snow except for the melt (no clamp hit)", () => {
    const p = createPile(300);
    p.heights.fill(20); // every column stays above 0, so the melt is never cut off
    p.heights[25] = 40;
    p.heights[26] = 3;
    const before = sum(p.heights);
    settlePile(p, 0.05, 100);
    const melted = 0.03 * 0.05 * p.heights.length;
    expect(sum(p.heights)).toBeCloseTo(before - melted, 2);
  });
  it("smooths a 40 px spike into a hill within a few seconds", () => {
    const p = createPile(300);
    p.heights[25] = 40;
    for (let t = 0; t < 5; t += 1 / 60) settlePile(p, 1 / 60, 100);
    let worst = 0;
    for (let i = 0; i < p.heights.length - 1; i++) worst = Math.max(worst, Math.abs(p.heights[i] - p.heights[i + 1]));
    expect(worst).toBeLessThanOrEqual(7.5);
    expect(Math.max(...p.heights)).toBeLessThan(20);
  });
  it("melts a 12 px pile to under 1 px within 600 s", () => {
    const p = createPile(300);
    p.heights.fill(12);
    for (let t = 0; t < 600; t += 0.1) settlePile(p, 0.1, 16);
    expect(Math.max(...p.heights)).toBeLessThan(1);
    expect(Math.min(...p.heights)).toBeGreaterThanOrEqual(0);
  });
  it("clamps huge, negative and NaN dt", () => {
    const a = createPile(300);
    const b = createPile(300);
    a.heights[10] = 30;
    b.heights[10] = 30;
    settlePile(a, 1000, 50);
    settlePile(b, 0.1, 50);
    expect(Array.from(a.heights)).toEqual(Array.from(b.heights));
    const c = createPile(60);
    c.heights[3] = 9;
    settlePile(c, -5, 16);
    settlePile(c, NaN, 16);
    expect(c.heights[3]).toBe(9);
  });
  it("clamps every column to maxHeight", () => {
    const p = createPile(60);
    p.heights.fill(30);
    settlePile(p, 0.05, 16);
    expect(Math.max(...p.heights)).toBeLessThanOrEqual(16);
  });
});

describe("pile simulation (seeded)", () => {
  it("reaches a visible depth in 180 s of landings (about 4 per second, 1280 px page)", () => {
    const rand = seeded(7);
    const p = createPile(1280);
    const dt = 1 / 30;
    for (let t = 0; t < 180; t += dt) {
      // Poisson-like landings: 4 per second on average, sizes 5..16.
      if (rand() < 4 * dt) landOnPile(p, rand() * 1280, 5 + rand() * 11, 16);
      settlePile(p, dt, 16);
    }
    const sorted = Array.from(p.heights).sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)];
    expect(median).toBeGreaterThanOrEqual(6);
    expect(median).toBeLessThanOrEqual(16);
    expect(sorted[sorted.length - 1]).toBeLessThanOrEqual(16);
  });
  it("never produces NaN or Infinity in a 100,000-step soak", () => {
    const rand = seeded(99);
    const p = createPile(900);
    for (let i = 0; i < 100000; i++) {
      if (rand() < 0.3) landOnPile(p, rand() * 1000 - 50, rand() * 20, 16);
      settlePile(p, rand() * 0.2, 16);
    }
    for (const v of p.heights) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(16);
    }
  });
});
