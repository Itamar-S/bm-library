// Plan geometry in SVG units (y points down, as in library_map.svg).

type Pt = { x: number; y: number };

export interface OrientedRect {
  cx: number;
  cy: number;
  /** along the long side */
  width: number;
  depth: number;
  /** unit vector along the long side */
  ux: number;
  uy: number;
}

const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Andrew's monotone chain. */
function convexHull(points: Pt[]): Pt[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const half = (list: Pt[]) => {
    const out: Pt[] = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(pts), ...half([...pts].reverse())];
}

/**
 * Smallest-area rectangle around the points (one side always lies on a hull edge). A curved shelf
 * segment becomes its chord-aligned box, which is how curved library shelving is built anyway.
 */
export function minAreaRect(points: Pt[]): OrientedRect {
  const hull = convexHull(points);
  let best: OrientedRect | null = null;
  let bestArea = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-9) continue;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    let minU = Infinity,
      maxU = -Infinity,
      minV = Infinity,
      maxV = -Infinity;
    for (const p of hull) {
      const u = p.x * ux + p.y * uy;
      const v = -p.x * uy + p.y * ux;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area >= bestArea) continue;
    bestArea = area;
    const mu = (minU + maxU) / 2,
      mv = (minV + maxV) / 2;
    const w = maxU - minU,
      d = maxV - minV;
    const center = { cx: mu * ux - mv * uy, cy: mu * uy + mv * ux };
    best = w >= d ? { ...center, width: w, depth: d, ux, uy } : { ...center, width: d, depth: w, ux: -uy, uy: ux };
  }
  if (!best) throw new Error("minAreaRect needs at least two distinct points");
  return best;
}

/** Centre of the circle best fitting the points (algebraic least squares). Null when they are collinear. */
export function circleCenter(points: Pt[]): Pt | null {
  let sxx = 0,
    sxy = 0,
    syy = 0,
    sx = 0,
    sy = 0,
    sxr = 0,
    syr = 0,
    sr = 0;
  for (const { x, y } of points) {
    const r = x * x + y * y;
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
    sx += x;
    sy += y;
    sxr += x * r;
    syr += y * r;
    sr += r;
  }
  const n = points.length;
  // Solve [sxx sxy sx; sxy syy sy; sx sy n] [D E F] = -[sxr syr sr] by Cramer's rule
  const det = (a: number[]) =>
    a[0]! * (a[4]! * a[8]! - a[5]! * a[7]!) -
    a[1]! * (a[3]! * a[8]! - a[5]! * a[6]!) +
    a[2]! * (a[3]! * a[7]! - a[4]! * a[6]!);
  const m = [sxx, sxy, sx, sxy, syy, sy, sx, sy, n];
  const d = det(m);
  if (Math.abs(d) < 1e-9) return null;
  const b = [-sxr, -syr, -sr];
  const D = det([b[0]!, sxy, sx, b[1]!, syy, sy, b[2]!, sy, n]) / d;
  const E = det([sxx, b[0]!, sx, sxy, b[1]!, sy, sx, b[2]!, n]) / d;
  return { x: -D / 2, y: -E / 2 };
}

/**
 * Shortest 8-way walk over a grid (A*), then pulled taut so it runs in straight lines between corners.
 * `blocked[j * cols + i]` marks cells you cannot walk through. Returns cell coordinates, or null.
 */
export function findPath(
  blocked: Uint8Array,
  cols: number,
  rows: number,
  start: [number, number],
  goal: [number, number],
): [number, number][] | null {
  const idx = (i: number, j: number) => j * cols + i;
  const free = (i: number, j: number) => i >= 0 && j >= 0 && i < cols && j < rows && !blocked[idx(i, j)];
  const h = (i: number, j: number) => Math.hypot(i - goal[0], j - goal[1]);
  const g = new Float64Array(cols * rows).fill(Infinity); // Float32 rounding re-opens nodes forever
  const done = new Uint8Array(cols * rows);
  const from = new Int32Array(cols * rows).fill(-1);
  const heap: [number, number][] = []; // [f, cell], binary min-heap
  const push = (f: number, c: number) => {
    heap.push([f, c]);
    for (let k = heap.length - 1; k > 0;) {
      const p = (k - 1) >> 1;
      if (heap[p]![0] <= heap[k]![0]) break;
      [heap[p], heap[k]] = [heap[k]!, heap[p]!];
      k = p;
    }
  };
  const pop = () => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let k = 0; ;) {
        const l = 2 * k + 1;
        const m = l + 1 < heap.length && heap[l + 1]![0] < heap[l]![0] ? l + 1 : l;
        if (l >= heap.length || heap[k]![0] <= heap[m]![0]) break;
        [heap[m], heap[k]] = [heap[k]!, heap[m]!];
        k = m;
      }
    }
    return top[1];
  };
  const s = idx(...start);
  const t = idx(...goal);
  g[s] = 0;
  push(h(...start), s);
  while (heap.length) {
    const c = pop();
    if (c === t) break;
    if (done[c]) continue; // stale heap entry
    done[c] = 1;
    const ci = c % cols;
    const cj = (c - ci) / cols;
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++) {
        const ni = ci + di;
        const nj = cj + dj;
        if ((!di && !dj) || !free(ni, nj)) continue;
        if (di && dj && !(free(ci + di, cj) && free(ci, cj + dj))) continue; // no squeezing past corners
        const n = idx(ni, nj);
        const cost = g[c]! + (di && dj ? Math.SQRT2 : 1);
        if (cost < g[n]!) {
          g[n] = cost;
          from[n] = c;
          push(cost + h(ni, nj), n);
        }
      }
  }
  if (s !== t && from[t] === -1) return null;
  const cells: [number, number][] = [];
  for (let c = t; c !== -1; c = from[c]!) cells.unshift([c % cols, Math.floor(c / cols)]);
  // Keep a corner only when the straight line past it would cross a blocked cell
  const clear = (a: [number, number], b: [number, number]) => {
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2);
    for (let k = 1; k < n; k++) {
      const i = Math.round(a[0] + ((b[0] - a[0]) * k) / n);
      const j = Math.round(a[1] + ((b[1] - a[1]) * k) / n);
      if (!free(i, j)) return false;
    }
    return true;
  };
  const out = [cells[0]!];
  for (let k = 1; k < cells.length - 1; k++) if (!clear(out.at(-1)!, cells[k + 1]!)) out.push(cells[k]!);
  if (cells.length > 1) out.push(cells.at(-1)!);
  return out;
}
