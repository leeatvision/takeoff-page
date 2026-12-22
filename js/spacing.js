// Spacing marks so they don't cover each other where a plan is crowded, such as a gang of switches (Lee, 2026-12-22).
// Only the drawing changes: a mark's saved x and y are never touched. The same sums as the engine's app/spacing.py, so
// the screen and the PDF look alike; change both together. See that file for why each step is there.
const SMALLEST = 0.55, CLEAR = 1.04, MAX_SHIFT = 10, FLAG_SHIFT = 18, ROUNDS = 80;

function shift(s, dx, dy) {
  s.dx += dx; s.dy += dy;
  const far = Math.hypot(s.dx, s.dy), most = s.flag ? FLAG_SHIFT : MAX_SHIFT;
  if (far > most) { s.dx *= most / far; s.dy *= most / far; }
}

function spread(spots) {
  const near = [], share = spots.map(() => 1);
  spots.forEach((a, i) => {
    for (let j = i + 1; j < spots.length; j++) {
      const b = spots[j];
      if (a.thin || b.thin) continue;
      const touch = (a.size + b.size) / 2, reach = touch * CLEAR + MAX_SHIFT + FLAG_SHIFT;
      if (Math.abs(a.x - b.x) > reach || Math.abs(a.y - b.y) > reach) continue;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      near.push([i, j, ...(d > 0.5 ? [(b.x - a.x) / d, (b.y - a.y) / d] : [1, 0])]);
      if (d < touch * CLEAR && !a.flag && !b.flag) {
        const f = Math.max(SMALLEST, d / (touch * CLEAR));
        share[i] = Math.min(share[i], f); share[j] = Math.min(share[j], f);
      }
    }
  });
  spots.forEach((s, i) => { s.drawn = s.size * share[i]; s.dx = 0; s.dy = 0; });
  for (let n = 0; n < ROUNDS; n++) {
    let moved = false;
    for (const [i, j, ux, uy] of near) {
      const a = spots[i], b = spots[j];
      const gx = b.x + b.dx - a.x - a.dx, gy = b.y + b.dy - a.y - a.dy;
      const want = ((a.drawn + b.drawn) / 2) * CLEAR;
      const along = gx * ux + gy * uy, off = gx * gx + gy * gy - along * along;
      if (off >= want * want) continue;
      const push = Math.sqrt(want * want - off) - along;
      if (push < 0.05) continue;
      moved = true;
      const wa = !!a.flag === !!b.flag ? 0.5 : a.flag ? 1 : 0;
      shift(a, -ux * push * wa, -uy * push * wa);
      shift(b, ux * push * (1 - wa), uy * push * (1 - wa));
    }
    if (!moved) break;
  }
}

const overlap = (a, b) => {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 ? w * h : 0;
};

function sides(s, w, h, gap) {
  const cx = s.x + s.dx, cy = s.y + s.dy, r = s.drawn / 2, k = r * 0.75, v = s.thin ? 1 : r, kv = s.thin ? 1 : k;
  const at = { left: [cx - r - gap - w, cy - h / 2], right: [cx + r + gap, cy - h / 2],
    above: [cx - w / 2, cy - v - h], below: [cx - w / 2, cy + v],
    "above left": [cx - k - w, cy - kv - h], "above right": [cx + k, cy - kv - h],
    "below left": [cx - k - w, cy + kv], "below right": [cx + k, cy + kv] };
  return Object.fromEntries(Object.entries(at).map(([n, [x, y]]) => [n, [x, y, x + w, y + h]]));
}

const CODE_ORDER = ["left", "above", "below", "right", "above left", "below left", "above right", "below right"];
const NUMBER_ORDER = ["right", "below right", "above right", "below", "above", "left", "below left", "above left"];

// Each code (usually left of its mark) and number (usually right) goes on the side where it covers least.
function placeWords(spots) {
  const boxes = spots.map((s) => {
    const cx = s.x + s.dx, cy = s.y + s.dy, r = s.drawn / 2, v = s.thin ? 1 : r;
    return [cx - r, cy - v, cx + r, cy + v];
  });
  const jobs = [];
  spots.forEach((s, i) => {
    s.numAt = null; s.codeAt = null;
    if (s.numW) jobs.push([i, "numAt", s.numW, s.wordH, NUMBER_ORDER]);
    if (s.codeW) jobs.push([i, "codeAt", s.codeW, s.wordH, CODE_ORDER]);
  });
  const near = spots.map((a, i) => spots.map((b, j) => j).filter((j) => j !== i && Math.abs(a.x - spots[j].x) < 120 && Math.abs(a.y - spots[j].y) < 70));
  for (const [i, key, w, h, order] of jobs) spots[i][key] = sides(spots[i], w, h, 1)[order[0]];
  for (let n = 0; n < 3; n++) {
    let changed = false;
    for (const [i, key, w, h, order] of jobs) {
      const others = [];
      for (const j of [i, ...near[i]]) for (const k of ["codeAt", "numAt"]) if (spots[j][k] && !(j === i && k === key)) others.push(spots[j][k]);
      const at = sides(spots[i], w, h, 1);
      let best = null;
      order.forEach((name, rank) => {
        const box = at[name];
        const cost = 2 * near[i].reduce((t, j) => t + overlap(box, boxes[j]), 0) + others.reduce((t, o) => t + overlap(box, o), 0) + w * h * 0.02 * rank;
        if (!best || cost < best.cost - 0.05) best = { cost, box };
      });
      if (best.box.some((v, k) => v !== spots[i][key][k])) { spots[i][key] = best.box; changed = true; }
    }
    if (!changed) break;
  }
}

// spots: [{ id, x, y, size, flag, thin, codeW, numW, wordH }]. Adds dx, dy (drawn this far from x, y), drawn (its
// size), codeAt and numAt ([x0, y0, x1, y1]) to each, and returns them by id.
export function arrange(spots) {
  spread(spots);
  placeWords(spots);
  return new Map(spots.map((s) => [s.id, s]));
}
