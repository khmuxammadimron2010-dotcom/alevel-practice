// The picture behind a subject card while the mouse is on it: one scene per subject (sceneForSubject in lib/wow/shapes.ts).
// Every scene has the same shape: set up once for the card's size, then return a function that draws one frame. They only
// draw; the canvas, the clock and the mouse are in SubjectScene.tsx. Colours come from CSS (main = blue, accent = gold).
import { seededRandom, type SceneName } from "@/lib/wow/shapes";

export type Stage = { pen: CanvasRenderingContext2D; w: number; h: number; main: string; accent: string };
/** t = seconds since the start, dt = seconds since the last frame, mx / my = the mouse on the card, in pixels */
export type Frame = (t: number, dt: number, mx: number, my: number) => void;

const TAU = Math.PI * 2;
/** 1 at the mouse, 0 from `reach` pixels away */
const nearness = (x: number, y: number, mx: number, my: number, reach: number) => Math.max(0, 1 - Math.hypot(x - mx, y - my) / reach);
/** Faint on the left, where the card's text is. */
const side = (x: number, w: number) => 0.1 + 0.9 * Math.min(1, Math.max(0, x / w)) ** 1.6;

function line(pen: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) {
  pen.beginPath();
  pen.moveTo(x1, y1);
  pen.lineTo(x2, y2);
  pen.stroke();
}
function dot(pen: CanvasRenderingContext2D, x: number, y: number, r: number) {
  pen.beginPath();
  pen.arc(x, y, r, 0, TAU);
  pen.fill();
}

/** Computer Science: ones and zeros rain down; near the mouse they flip and light up. */
function bits({ pen, w, h, main, accent }: Stage): Frame {
  const CELL = 14;
  const TAIL = 9; // bits behind the bright one
  const cols = Math.ceil(w / CELL);
  const rows = Math.ceil(h / CELL);
  const values = Array.from({ length: cols * rows }, () => (Math.random() < 0.5 ? "0" : "1"));
  // each column has one drop falling at its own speed (in bits per second)
  const drops = Array.from({ length: cols }, () => ({ y: -Math.random() * (rows + 4), speed: 9 + Math.random() * 16 }));
  pen.font = `700 ${CELL - 2}px ui-monospace, Consolas, monospace`;
  return (_t, dt, mx, my) => {
    for (let c = 0; c < cols; c++) {
      const drop = drops[c];
      drop.y += drop.speed * dt;
      if (drop.y - TAIL > rows) drop.y = -Math.random() * 5;
      const x = (c + 0.5) * CELL;
      for (let r = 0; r < rows; r++) {
        const y = (r + 0.5) * CELL;
        const behind = drop.y - r;
        const tail = behind >= 0 && behind < TAIL ? 1 - behind / TAIL : 0;
        const near = nearness(x, y, mx, my, 62);
        const light = Math.max(tail * 0.8, near);
        if (light <= 0.03) continue;
        const i = r * cols + c;
        if (Math.random() < 0.02 + near * 0.18) values[i] = values[i] === "0" ? "1" : "0";
        pen.globalAlpha = Math.min(1, light * side(x, w));
        pen.fillStyle = near > 0.25 || behind < 1 ? accent : main;
        pen.fillText(values[i], x, y);
      }
    }
  };
}

/** Biology: a DNA double helix turns across the whole card; the base pairs near the mouse open up and light. */
function dna({ pen, w, h, main, accent }: Stage): Frame {
  const size = Math.min(h * 0.27, 44);
  const STEP = 9;
  return (t, _dt, mx) => {
    for (let x = -STEP; x <= w + STEP; x += STEP) {
      const near = Math.max(0, 1 - Math.abs(x - mx) / 80);
      const swell = near * near * (3 - 2 * near); // smooth
      const turn = (x / size) * 1.35 - t * 1.7;
      const reach = size * (1 + 0.45 * swell);
      const middle = h / 2 + Math.sin(x / 90 + t * 0.6) * h * 0.05;
      const [y1, y2] = [middle + Math.sin(turn) * reach, middle - Math.sin(turn) * reach];
      const depth = Math.cos(turn); // 1 = this strand is in front
      const fade = side(x, w);
      pen.lineWidth = 1.5;
      pen.strokeStyle = near > 0.3 ? accent : main;
      pen.globalAlpha = fade * (0.25 + 0.6 * swell);
      line(pen, x, y1, x, y2);
      pen.fillStyle = main;
      pen.globalAlpha = fade * (0.65 + 0.35 * depth);
      dot(pen, x, y1, 2.6 + 1.3 * depth);
      pen.globalAlpha = fade * (0.65 - 0.35 * depth);
      dot(pen, x, y2, 2.6 - 1.3 * depth);
    }
  };
}

/** Chemistry: a lattice of carbon rings; electrons run along the bonds and leave them glowing. */
function lattice({ pen, w, h, main, accent }: Stage): Frame {
  const R = 17; // length of a bond
  const atoms: { x: number; y: number; bonds: number[] }[] = [];
  const bonds: { a: number; b: number; heat: number }[] = [];
  const known = new Map<string, number>();
  const atom = (x: number, y: number) => {
    const key = `${Math.round(x / 3)},${Math.round(y / 3)}`;
    let i = known.get(key);
    if (i === undefined) known.set(key, (i = atoms.push({ x, y, bonds: [] }) - 1));
    return i;
  };
  const wide = R * Math.sqrt(3);
  for (let row = -1; row * R * 1.5 < h + R; row++) {
    for (let col = -1; col * wide < w + wide; col++) {
      const [cx, cy] = [(col + (row & 1) / 2) * wide, row * R * 1.5];
      const ring = [0, 1, 2, 3, 4, 5].map((k) => atom(cx + R * Math.sin((k * TAU) / 6), cy + R * Math.cos((k * TAU) / 6)));
      ring.forEach((a, k) => {
        const b = ring[(k + 1) % 6];
        if (atoms[a].bonds.some((i) => bonds[i].a === b || bonds[i].b === b)) return; // shared with a neighbour ring
        const i = bonds.push({ a, b, heat: 0 }) - 1;
        atoms[a].bonds.push(i);
        atoms[b].bonds.push(i);
      });
    }
  }
  const count = Math.max(6, Math.round((w * h) / 3600));
  const electrons = Array.from({ length: count }, () => {
    const at = Math.floor(Math.random() * atoms.length);
    return { from: at, bond: atoms[at].bonds[0], way: Math.random(), speed: 4 + Math.random() * 4 };
  });
  return (_t, dt, mx, my) => {
    pen.lineWidth = 1.6;
    for (const bond of bonds) {
      const [a, b] = [atoms[bond.a], atoms[bond.b]];
      const x = (a.x + b.x) / 2;
      const near = nearness(x, (a.y + b.y) / 2, mx, my, 70);
      pen.strokeStyle = near > 0.45 ? accent : main;
      pen.globalAlpha = side(x, w) * Math.min(1, 0.2 + 0.55 * bond.heat + 0.8 * near);
      line(pen, a.x, a.y, b.x, b.y);
      bond.heat = Math.max(0, bond.heat - dt * 1.3);
    }
    pen.fillStyle = accent;
    for (const e of electrons) {
      e.way += dt * e.speed;
      if (e.way >= 1) {
        const old = bonds[e.bond];
        e.from = old.a === e.from ? old.b : old.a;
        const choices = atoms[e.from].bonds.filter((i) => i !== e.bond);
        e.bond = choices.length > 0 ? choices[Math.floor(Math.random() * choices.length)] : e.bond;
        e.way = 0;
      }
      const bond = bonds[e.bond];
      bond.heat = 1;
      const [a, b] = [atoms[e.from], atoms[bond.a === e.from ? bond.b : bond.a]];
      const x = a.x + (b.x - a.x) * e.way;
      pen.globalAlpha = side(x, w);
      dot(pen, x, a.y + (b.y - a.y) * e.way, 2.8);
    }
  };
}

/** Physics: a field of compass needles; the mouse is a slowly turning magnet. */
function field({ pen, w, h, main, accent }: Stage): Frame {
  const GAP = 18;
  return (t, _dt, mx, my) => {
    const [px, py] = [Math.cos(t * 1.1), Math.sin(t * 1.1)]; // where the magnet's north points
    pen.lineCap = "round";
    pen.lineWidth = 2;
    for (let y = GAP / 2; y < h + GAP / 2; y += GAP) {
      for (let x = GAP / 2; x < w + GAP / 2; x += GAP) {
        const d = Math.hypot(x - mx, y - my) || 1;
        const [rx, ry] = [(x - mx) / d, (y - my) / d];
        const along = 3 * (px * rx + py * ry); // the field of a dipole: 3(m.r)r - m
        const [fx, fy] = [along * rx - px, along * ry - py];
        const size = Math.hypot(fx, fy) || 1;
        const strong = Math.max(0, 1 - d / 150);
        const half = 4 + 3.5 * strong;
        const [dx, dy] = [(fx / size) * half, (fy / size) * half];
        pen.globalAlpha = side(x, w) * (0.3 + 0.7 * strong);
        pen.strokeStyle = main;
        line(pen, x - dx, y - dy, x, y);
        pen.strokeStyle = accent; // the north end
        line(pen, x, y, x + dx, y + dy);
      }
    }
  };
}

/** Mathematics: a moving curve on graph paper, the area under it in thin strips, and the tangent where the mouse is. */
function graph({ pen, w, h, main, accent }: Stage): Frame {
  const GRID = 20;
  const middle = h * 0.52;
  return (t, _dt, mx) => {
    const curve = (x: number) => middle - h * (0.2 * Math.sin(x / 38 - t * 1.5) + 0.1 * Math.sin(x / 17 + t * 0.9));
    pen.strokeStyle = main;
    pen.lineWidth = 1;
    for (let x = GRID / 2; x < w; x += GRID) {
      pen.globalAlpha = 0.16 * side(x, w);
      line(pen, x, 0, x, h);
    }
    for (let y = middle % GRID; y < h; y += GRID) {
      for (let x = 0; x < w; x += GRID) {
        pen.globalAlpha = (Math.abs(y - middle) < 1 ? 0.6 : 0.16) * side(x, w);
        line(pen, x, y, x + GRID, y);
      }
    }
    pen.fillStyle = main;
    for (let x = 0; x < w; x += 7) {
      pen.globalAlpha = 0.22 * side(x, w);
      pen.fillRect(x, middle, 5, curve(x + 2.5) - middle);
    }
    pen.lineWidth = 2.6;
    for (let x = 0; x < w; x += 4) {
      pen.globalAlpha = side(x, w);
      line(pen, x, curve(x), x + 4, curve(x + 4));
    }
    const slope = (curve(mx + 1) - curve(mx - 1)) / 2;
    const half = 52 / Math.hypot(1, slope);
    pen.globalAlpha = Math.max(0.45, side(mx, w));
    pen.strokeStyle = pen.fillStyle = accent;
    pen.lineWidth = 2;
    line(pen, mx - half, curve(mx) - slope * half, mx + half, curve(mx) + slope * half);
    dot(pen, mx, curve(mx), 4.5);
  };
}

/** English and other reading subjects: loose letters drift about, and fall into their line of Shakespeare near the mouse. */
function letters({ pen, w, h, main, accent }: Stage): Frame {
  const TEXT = "to be or not to be that is the question whether tis nobler in the mind to suffer ";
  const [CELL, LINE] = [13, 23];
  const rand = seededRandom(7);
  const all: { x: number; y: number; char: string; dx: number; dy: number; spin: number; pace: number }[] = [];
  let i = 0;
  for (let y = LINE / 2; y < h + LINE / 2; y += LINE) {
    for (let x = CELL / 2; x < w; x += CELL) {
      const char = TEXT[i++ % TEXT.length];
      if (char !== " ") all.push({ x, y, char, dx: (rand() - 0.5) * 46, dy: (rand() - 0.5) * 46, spin: (rand() - 0.5) * 3, pace: 0.5 + rand() });
    }
  }
  pen.font = "600 18px Georgia, 'Times New Roman', serif";
  return (t, _dt, mx, my) => {
    for (const l of all) {
      const near = nearness(l.x, l.y, mx, my, 125);
      const loose = 1 - Math.min(1, near * 1.8);
      const sway = Math.sin(t * l.pace + l.dx) * 7;
      pen.save();
      pen.translate(l.x + (l.dx + sway) * loose, l.y + (l.dy - sway) * loose);
      pen.rotate(l.spin * loose);
      pen.globalAlpha = side(l.x, w) * (0.3 + 0.7 * (1 - loose));
      pen.fillStyle = loose < 0.05 ? accent : main;
      pen.fillText(l.char, 0, 0);
      pen.restore();
    }
  };
}

/** Business, economics, accounting: a price chart that keeps moving, with a cross-hair on the mouse. */
function market({ pen, w, h, main, accent }: Stage): Frame {
  const STEP = 13;
  const count = Math.ceil(w / STEP) + 2;
  // prices are parts of the card's height (0 = top); each candle starts where the last one ended
  const next = (open: number) => {
    const close = Math.min(0.82, Math.max(0.18, open + (Math.random() - 0.5) * 0.42 + (0.5 - open) * 0.05));
    return { open, close, high: Math.min(open, close) - Math.random() * 0.08, low: Math.max(open, close) + Math.random() * 0.08 };
  };
  const candles = [next(0.6)];
  while (candles.length < count) candles.push(next(candles[candles.length - 1].close));
  let shift = 0;
  return (_t, dt, mx, my) => {
    shift += dt * 30;
    while (shift >= STEP) {
      shift -= STEP;
      candles.shift();
      candles.push(next(candles[candles.length - 1].close));
    }
    pen.lineWidth = 1.5;
    candles.forEach((c, i) => {
      const x = i * STEP - shift;
      const near = Math.abs(x - mx) < STEP / 2;
      pen.globalAlpha = side(x, w) * (near ? 1 : 0.7);
      pen.strokeStyle = pen.fillStyle = near ? accent : main;
      line(pen, x, c.high * h, x, c.low * h);
      const [top, tall] = [Math.min(c.open, c.close) * h, Math.max(2, Math.abs(c.open - c.close) * h)];
      if (c.close < c.open) pen.fillRect(x - 4, top, 8, tall); // the price went up: full; down: empty
      else {
        pen.clearRect(x - 4, top, 8, tall);
        pen.strokeRect(x - 4, top, 8, tall);
      }
    });
    pen.globalAlpha = 0.6;
    pen.strokeStyle = accent;
    pen.lineWidth = 1;
    pen.setLineDash([4, 4]);
    line(pen, 0, my, w, my);
    line(pen, mx, 0, mx, h);
    pen.setLineDash([]);
  };
}

/** Every other subject: a sheet of dots with rings running out from the mouse, like a drop in water. */
function ripple({ pen, w, h, main, accent }: Stage): Frame {
  const GAP = 13;
  return (t, _dt, mx, my) => {
    for (let y = GAP / 2; y < h; y += GAP) {
      for (let x = GAP / 2; x < w; x += GAP) {
        const d = Math.hypot(x - mx, y - my);
        const up = Math.max(0, Math.sin(d / 13 - t * 5)) * Math.max(0.15, 1 - d / 240);
        pen.globalAlpha = side(x, w) * (0.25 + 0.75 * up);
        pen.fillStyle = up > 0.6 ? accent : main;
        dot(pen, x, y, 1.3 + 3.2 * up);
      }
    }
  };
}

export const SCENES: Record<SceneName, (stage: Stage) => Frame> = { bits, dna, lattice, field, graph, letters, market, ripple };
