// Pure snow maths (no DOM, no Math.random: randomness comes in through the `rand` argument).
// Used by components/SnowField.tsx, which only draws what these functions compute.

export type Flake = {
  x: number; // position in px
  y: number;
  size: number; // flake diameter in px (5..16)
  speed: number; // fall speed in px per second (bigger flakes fall faster)
  sway: number; // side-to-side sway strength in px per second
  phase: number; // sway offset so flakes do not move in step
  vx: number; // extra sideways speed from the mouse "wind" (decays to 0)
  rot: number; // rotation in radians
  spin: number; // rotation speed in radians per second
};

const MAX_DT = 0.05; // never jump more than 50 ms (a slow frame or a returning tab)
const MAX_VX = 400; // wind speed limit in px per second

// How many flakes fit the screen: about one per 14,000 px2, between 40 and 140; phones get about half (at least 25).
export function flakeCountFor(width: number, height: number, isNarrow: boolean): number {
  const full = Math.min(140, Math.max(40, Math.round((width * height) / 14000)));
  return isNarrow ? Math.max(25, Math.round(full / 2)) : full;
}

// Make `count` flakes spread over the whole box.
export function createFlakes(count: number, width: number, height: number, rand: () => number): Flake[] {
  const flakes: Flake[] = [];
  for (let i = 0; i < count; i++) {
    const t = rand(); // 0 = small and slow, 1 = big and fast
    flakes.push({
      x: rand() * width,
      y: rand() * height,
      size: 5 + t * 11,
      speed: 25 + t * 55,
      sway: 6 + rand() * 18,
      phase: rand() * Math.PI * 2,
      vx: 0,
      rot: rand() * Math.PI * 2,
      spin: (rand() - 0.5) * 1.2,
    });
  }
  return flakes;
}

// Move every flake forward by dtSeconds (mutates the flakes).
export function stepFlakes(flakes: Flake[], dtSeconds: number, width: number, height: number, timeSeconds: number): void {
  const dt = Math.min(Math.max(dtSeconds, 0), MAX_DT);
  const decay = Math.exp(-1.6 * dt);
  for (let i = 0; i < flakes.length; i++) {
    const f = flakes[i];
    f.y += f.speed * dt;
    f.x += (Math.sin(timeSeconds * 0.8 + f.phase) * f.sway + f.vx) * dt;
    f.rot += f.spin * dt;
    f.vx *= decay;
    // Out of the bottom: come back in at the top.
    if (f.y - f.size > height) f.y = -f.size;
    // Left and right wrap with a margin so a flake never pops in view.
    const margin = f.size * 2;
    if (f.x < -margin) f.x = width + margin;
    else if (f.x > width + margin) f.x = -margin;
  }
}

// The mouse acts like wind: flakes near (px, py) are pushed the way the pointer moves (mutates the flakes).
export function applyPointer(flakes: Flake[], px: number, py: number, pvx: number, pvy: number, radius: number): void {
  if (radius <= 0) return;
  const r2 = radius * radius;
  for (let i = 0; i < flakes.length; i++) {
    const f = flakes[i];
    const dx = f.x - px;
    const dy = f.y - py;
    const d2 = dx * dx + dy * dy;
    if (d2 >= r2) continue; // outside the radius: untouched
    const falloff = (1 - Math.sqrt(d2) / radius) ** 2;
    f.vx += pvx * falloff * 0.6;
    if (f.vx > MAX_VX) f.vx = MAX_VX;
    else if (f.vx < -MAX_VX) f.vx = -MAX_VX;
    f.y += pvy * falloff * 0.02;
  }
}

// ---------------------------------------------------------------------------
// Snow pile: snow that gathers at the bottom of the page where flakes land.
// heights[i] = snow depth in px in column i; every column is `cell` px wide.
//
// Design target: about 70 flakes landing 3-5 per second on a 1280 px page add
// about 0.09 px/s to an average column (a flake of size 10 adds 5 px spread
// over 5 columns of a 214-column pile). The melt takes 0.03 px/s from every
// column, so the pile reaches a visible 8-14 px in 2-3 minutes and then stays
// near maxHeight (16) because the clamp, slumping and melt balance the landings.
// tests/snow-physics.test.ts proves this with a seeded simulation.
// ---------------------------------------------------------------------------

export type Pile = { cell: number; heights: Float32Array };

const PILE_CELL = 6; // default column width in px
const LAND_FACTOR = 0.5; // a flake adds about size * 0.5 px of snow
const LAND_WEIGHTS = [0.1, 0.2, 0.4, 0.2, 0.1]; // share per column: -2..+2 around the flake (sums to 1)
const REPOSE = 7; // largest allowed height difference between neighbours (about 1.2 cells)
const SLUMP_RATE = 8; // share of the excess moved per second (capped at 0.5 per step)
const MELT_PER_SECOND = 0.03; // px per second lost from every column
const MAX_PILE_DT = 0.1; // never simulate more than 100 ms at once

// An empty pile: ceil(width / cell) columns, all 0.
export function createPile(width: number, cell: number = PILE_CELL): Pile {
  const c = cell > 0 && Number.isFinite(cell) ? cell : PILE_CELL;
  const n = Math.max(1, Math.ceil((Number.isFinite(width) ? Math.max(width, 0) : 0) / c));
  return { cell: c, heights: new Float32Array(n) };
}

// A pile for a new width that keeps the old shape (linear sampling of the old heights).
export function resizePile(pile: Pile, width: number): Pile {
  const next = createPile(width, pile.cell);
  const oldN = pile.heights.length;
  const n = next.heights.length;
  for (let i = 0; i < n; i++) {
    // Same relative position in the old pile (column centres).
    const t = n === 1 ? 0 : (i / (n - 1)) * (oldN - 1);
    const lo = Math.floor(t);
    const hi = Math.min(oldN - 1, lo + 1);
    const frac = t - lo;
    const v = pile.heights[lo] * (1 - frac) + pile.heights[hi] * frac;
    next.heights[i] = Number.isFinite(v) ? v : 0;
  }
  return next;
}

// Snow depth at pixel x: linear between neighbouring column centres, clamped at the edges.
export function pileHeightAt(pile: Pile, x: number): number {
  const n = pile.heights.length;
  if (!Number.isFinite(x)) return 0;
  const t = x / pile.cell - 0.5; // position measured in columns from the first centre
  if (t <= 0) return pile.heights[0];
  if (t >= n - 1) return pile.heights[n - 1];
  const lo = Math.floor(t);
  const frac = t - lo;
  return pile.heights[lo] * (1 - frac) + pile.heights[lo + 1] * frac;
}

// True when the flake's lower part has reached the top of the snow.
export function shouldLand(flakeY: number, flakeSize: number, baseline: number, pileHeight: number): boolean {
  return flakeY + flakeSize * 0.4 >= baseline - pileHeight;
}

// Add a landed flake's snow around x (mutates the pile). Safe for x outside the range.
export function landOnPile(pile: Pile, x: number, size: number, maxHeight: number): void {
  const n = pile.heights.length;
  if (!Number.isFinite(x) || !Number.isFinite(size) || x < 0 || x >= n * pile.cell) return;
  const centre = Math.min(n - 1, Math.floor(x / pile.cell));
  const amount = Math.max(size, 0) * LAND_FACTOR;
  for (let k = -2; k <= 2; k++) {
    const i = centre + k;
    if (i < 0 || i >= n) continue; // snow that would fall off the edge is dropped
    pile.heights[i] = Math.min(maxHeight, pile.heights[i] + amount * LAND_WEIGHTS[k + 2]);
  }
}

// Let the pile slump and melt for dtSeconds (mutates the pile).
export function settlePile(pile: Pile, dtSeconds: number, maxHeight: number): void {
  const h = pile.heights;
  const n = h.length;
  const dt = Math.min(Math.max(Number.isFinite(dtSeconds) ? dtSeconds : 0, 0), MAX_PILE_DT);
  if (dt === 0) return;
  // Slumping: where two neighbours differ by more than REPOSE, the higher one gives
  // part of the excess to the lower one. Changes are collected first so the order
  // of the columns does not matter.
  const delta = new Float32Array(n);
  const share = Math.min(0.5, SLUMP_RATE * dt);
  for (let i = 0; i < n - 1; i++) {
    const diff = h[i] - h[i + 1];
    const excess = Math.abs(diff) - REPOSE;
    if (excess <= 0) continue;
    const move = (excess / 2) * share; // moving half the excess would level the pair exactly
    const dir = diff > 0 ? 1 : -1;
    delta[i] -= dir * move;
    delta[i + 1] += dir * move;
  }
  const melt = MELT_PER_SECOND * dt;
  for (let i = 0; i < n; i++) {
    const v = h[i] + delta[i] - melt;
    h[i] = Number.isFinite(v) ? Math.min(maxHeight, Math.max(0, v)) : 0;
  }
}
