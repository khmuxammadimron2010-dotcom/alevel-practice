// The 3D shapes the particle cloud turns into (components/wow/ParticleCloud.tsx). Pure maths: no browser, no colours,
// so a test can check it. Every shape is `count` points inside roughly -1..1, plus a flag for the points that are
// drawn in the highlight colour (the rungs of the DNA, the nucleus of the atom...).

export type ShapeName = "helix" | "atom" | "ring" | "wave" | "cube" | "book" | "globe";
export type Shape = { points: Float32Array; accent: Uint8Array };

/** What each shape is, for the small caption under the cloud. */
export const SHAPE_LABELS: Record<ShapeName, { subject: string; title: string }> = {
  helix: { subject: "Biology", title: "DNA double helix" },
  atom: { subject: "Physics", title: "Electrons in orbit" },
  ring: { subject: "Chemistry", title: "Benzene ring" },
  wave: { subject: "Mathematics", title: "y = cos(r) in 3D" },
  cube: { subject: "Computer Science", title: "Logic cube" },
  book: { subject: "Reading", title: "Open book" },
  globe: { subject: "The world", title: "Globe" },
};

/** The order on the log-in page. */
export const SHOWCASE: ShapeName[] = ["helix", "atom", "ring", "wave", "cube"];

/** Which shape belongs to a subject (from its name); a subject we do not know gets the globe. */
export function shapeForSubject(name: string): ShapeName {
  const n = name.toLowerCase();
  if (/comput|informat|program|\bict\b|\bit\b/.test(n)) return "cube";
  if (/bio/.test(n)) return "helix";
  if (/chem/.test(n)) return "ring";
  if (/phys/.test(n)) return "atom";
  if (/math|statist|mechanic/.test(n)) return "wave";
  if (/english|writing|literat|language|general paper|history|law/.test(n)) return "book";
  return "globe";
}

/** The moving picture behind a subject's card (components/wow/scenes.ts). */
export type SceneName = "bits" | "dna" | "lattice" | "field" | "graph" | "letters" | "market" | "ripple";

const SCENE_OF_SHAPE: Record<ShapeName, SceneName> = { cube: "bits", helix: "dna", ring: "lattice", atom: "field", wave: "graph", book: "letters", globe: "ripple" };

/** Which scene belongs to a subject; a subject we do not know gets the ripple. */
export function sceneForSubject(name: string): SceneName {
  if (/econom|business|account|commerce|financ/.test(name.toLowerCase())) return "market";
  return SCENE_OF_SHAPE[shapeForSubject(name)];
}

/** A small repeatable random generator (same seed, same cloud). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The height of the maths surface at distance r from the middle, at time t (seconds): a ripple that dies away. */
export function rippleHeight(r: number, t: number): number {
  return (0.42 * Math.cos(9 * r - 2.2 * t)) / (1 + 2.4 * r);
}

type P = [number, number, number, boolean?]; // x, y, z, highlighted

/** A random point ON a small ball. */
function ball(rand: () => number, x: number, y: number, z: number, r: number): [number, number, number] {
  const u = rand() * 2 - 1;
  const a = rand() * Math.PI * 2;
  const s = Math.sqrt(1 - u * u);
  return [x + r * s * Math.cos(a), y + r * u, z + r * s * Math.sin(a)];
}

function pointOf(name: ShapeName, rand: () => number): P {
  const TAU = Math.PI * 2;
  const pick = rand();
  const fuzz = () => (rand() - 0.5) * 0.035; // a little thickness, so lines look like tubes of dust
  switch (name) {
    case "helix": {
      const turns = 1.6;
      if (pick < 0.7) {
        const h = rand() * 2 - 1;
        const a = h * turns * Math.PI + (pick < 0.35 ? 0 : Math.PI);
        return [0.4 * Math.cos(a) + fuzz(), h * 1.05 + fuzz(), 0.4 * Math.sin(a) + fuzz()];
      }
      const steps = 15; // the base pairs
      const h = (Math.floor(rand() * steps) / (steps - 1)) * 2 - 1;
      const a = h * turns * Math.PI;
      const k = rand() * 2 - 1;
      return [0.38 * k * Math.cos(a), h * 1.05 + fuzz() * 0.5, 0.38 * k * Math.sin(a), true];
    }
    case "atom": {
      if (pick < 0.2) return [...ball(rand, 0, 0, 0, 0.17 * Math.cbrt(0.4 + 0.6 * rand())), true];
      const orbit = Math.floor(rand() * 3);
      const tilt = (orbit * Math.PI) / 3;
      const a = rand() * TAU;
      const [ex, ez] = [Math.cos(a), 0.36 * Math.sin(a)];
      if (pick < 0.34) {
        const e = orbit * 2.1 + 0.6; // one electron per orbit
        const [bx, bz] = [Math.cos(e), 0.36 * Math.sin(e)];
        return [...ball(rand, bx * Math.cos(tilt) - bz * Math.sin(tilt), bx * Math.sin(tilt) + bz * Math.cos(tilt), 0.55 * Math.sin(e), 0.075), true];
      }
      return [ex * Math.cos(tilt) - ez * Math.sin(tilt) + fuzz(), ex * Math.sin(tilt) + ez * Math.cos(tilt) + fuzz(), 0.55 * Math.sin(a) + fuzz()];
    }
    case "ring": {
      const i = Math.floor(rand() * 6);
      const at = (k: number, r: number): [number, number] => [r * Math.sin((k * TAU) / 6), r * Math.cos((k * TAU) / 6)];
      const [cx, cy] = at(i, 0.6);
      const [nx, ny] = at(i + 1, 0.6);
      const [hx, hy] = at(i, 1);
      if (pick < 0.42) return ball(rand, cx, cy, 0, 0.13); // carbon
      if (pick < 0.6) return [...ball(rand, hx, hy, 0, 0.08), true]; // hydrogen
      const k = rand();
      if (pick < 0.78) return [cx + (nx - cx) * k + fuzz(), cy + (ny - cy) * k + fuzz(), fuzz()];
      if (pick < 0.86) return [cx + (hx - cx) * k + fuzz(), cy + (hy - cy) * k + fuzz(), fuzz()];
      const a = rand() * TAU; // the shared electrons
      return [0.36 * Math.cos(a) + fuzz(), 0.36 * Math.sin(a) + fuzz(), fuzz()];
    }
    case "wave": {
      const step = 1 / 17; // on grid lines, like a graph drawn by a calculator
      const line = Math.round((rand() * 2 - 1) / step) * step;
      const along = (rand() * 2 - 1) * Math.sqrt(Math.max(0, 1 - line * line)); // a round plate: no corners sticking out
      const [x, z] = pick < 0.5 ? [along, line] : [line, along];
      const r = Math.hypot(x, z);
      return [x, rippleHeight(r, 0), z, r < 0.16];
    }
    case "cube": {
      const s = 0.62;
      const corner = () => (rand() < 0.5 ? -s : s);
      if (pick < 0.22) return [...ball(rand, corner(), corner(), corner(), 0.085), true];
      const size = pick < 0.7 ? s : s * 0.45; // a cube inside a cube
      const edge = [rand() < 0.5 ? -size : size, rand() < 0.5 ? -size : size, (rand() * 2 - 1) * size];
      const axis = Math.floor(rand() * 3);
      const e = [edge[(axis + 2) % 3], edge[axis % 3], edge[(axis + 1) % 3]];
      if (pick > 0.88) {
        const k = 0.45 + 0.55 * rand(); // the struts between the two
        return [corner() * k, corner() * k, corner() * k].map((v) => Math.sign(v) * s * k) as [number, number, number];
      }
      return [e[0] + fuzz(), e[1] + fuzz(), e[2] + fuzz()];
    }
    case "book": {
      const side = pick < 0.5 ? -1 : 1;
      const u = rand();
      const v = rand() * 2 - 1;
      const line = rand() < 0.45; // the lines of text
      const row = line ? (Math.round(v * 5) / 5) * 0.8 : v;
      const lift = 0.3 * Math.sin(Math.min(1, u * 1.15) * Math.PI) - 0.18;
      return [side * u * 0.95, lift + fuzz() * 0.6, row * 0.7, line && u > 0.12 && u < 0.88];
    }
    case "globe": {
      if (pick < 0.5) return ball(rand, 0, 0, 0, 0.85);
      const lat = pick < 0.75;
      const a = rand() * TAU;
      const b = lat ? (Math.floor(rand() * 5) - 2) * 0.5 : (Math.floor(rand() * 6) * Math.PI) / 6;
      if (lat) return [0.86 * Math.cos(b) * Math.cos(a), 0.86 * Math.sin(b), 0.86 * Math.cos(b) * Math.sin(a), true];
      return [0.86 * Math.cos(a) * Math.cos(b), 0.86 * Math.sin(a), 0.86 * Math.cos(a) * Math.sin(b), true];
    }
  }
}

export function makeShape(name: ShapeName, count: number, seed = 7): Shape {
  const rand = seededRandom(seed);
  const points = new Float32Array(count * 3);
  const accent = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const p = pointOf(name, rand);
    points[i * 3] = p[0];
    points[i * 3 + 1] = p[1];
    points[i * 3 + 2] = p[2];
    accent[i] = p[3] ? 1 : 0;
  }
  return { points, accent };
}

/** How big the celebration for a finished test is: 0 = none (never celebrate a weak score), 1 = nice, 2 = great, 3 = fireworks. */
export function celebrationLevel(percent: number): 0 | 1 | 2 | 3 {
  if (percent >= 90) return 3;
  if (percent >= 70) return 2;
  if (percent >= 50) return 1;
  return 0;
}
