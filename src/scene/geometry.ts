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
