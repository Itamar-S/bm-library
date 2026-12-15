// Navigation maths with no three.js in it, so every rule can be tested on its own.

const RAD = Math.PI / 180;
/** Orbit points rest at mid-shelf height, never on the planks. */
export const PIVOT_Y = 1.1;
/** Lowest the orbit point and the camera may go. */
export const FLOOR_Y = 0.1;
export const MIN_RADIUS = 0.5;
/** A view within this angle of a case's front counts as facing its shelves. */
export const FACING = 75 * RAD;

/** The views, in the order the button on the map goes through them. */
export const VIEWS = ["overview", "explore", "plan"] as const;
export type NavMode = (typeof VIEWS)[number];
export const nextView = (mode: NavMode): NavMode => VIEWS[(VIEWS.indexOf(mode) + 1) % VIEWS.length]!;

const asView = (v: string | null) => VIEWS.find((mode) => mode === v);
/** The view the page opens in: the one a link asks for, else the one chosen last time. */
export const startView = (url: string | null, stored: string | null): NavMode =>
  asView(url) ?? asView(stored) ?? "overview";

/** Vertical field of view of the overview, in degrees. The camera's zoom narrows or widens it for other views. */
export const BASE_FOV = 42;
/** So narrow that walls stand upright: the plan reads as flat, and the camera can still fly into it. */
export const PLAN_FOV = 10;
/** Among the shelves: about what an eye takes in. A tall phone gets a little more, its view is so thin. */
export const exploreFov = (aspect: number) => (aspect < 0.62 ? 56 : 47);

export const halfTan = (fov: number) => Math.tan((fov * RAD) / 2);
/** Camera zoom that turns the overview's field of view into `fov`. */
export const lensZoom = (fov: number) => halfTan(BASE_FOV) / halfTan(fov);

/** How far from the face of a case the camera sees all of it, with a margin round it. */
export function columnDistance(width: number, height: number, tanX: number, tanY: number, fill = 0.84) {
  return Math.max(width / tanX, height / tanY) / (2 * fill);
}

/**
 * How much (0 to 1) of what stands between the camera and an inspected case is cut away. All of it when the
 * view is square to the case (`facing`: cosine of the angle off it), none once the camera turns, backs
 * further off (`back` metres) or slides well away along the aisle (`side` metres).
 */
export function cutWeight(facing: number, back: number, side: number) {
  return smoothstep(0.9, 0.985, facing) * (1 - smoothstep(0.5, 1.5, back)) * (1 - smoothstep(2.5, 4, side));
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

export function smoothstep(a: number, b: number, x: number) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Browsers report both devices as wheels. Keep a fast swipe panning through its larger samples. */
export function wheelInput(dx: number, dy: number, mode: number, ctrl: boolean, swiping = false) {
  if (ctrl) return "pinch";
  if (mode !== 0) return "wheel";
  if (dx || Math.abs(dy) < 80 || (swiping && dy % 100 && dy % 120)) return "pan";
  return "wheel";
}

/** Zoom factor for a wheel notch or trackpad pinch, capped at about two notches. */
export function wheelFactor(deltaY: number, deltaMode: number, ctrlKey: boolean, pageHeight = 800) {
  let px = deltaMode === 1 ? deltaY * 33 : deltaMode === 2 ? deltaY * pageHeight : deltaY;
  if (ctrlKey) px *= 6;
  return Math.exp(clamp(px, -240, 240) * 0.0016);
}

/** `d` scaled by `k` and held in [min, max]. A distance already outside the range may only move back in. */
export function zoomDistance(d: number, k: number, min: number, max: number) {
  return clamp(d * k, Math.min(min, d), Math.max(max, d));
}

/**
 * Polar angle (0 looks straight down, 90 degrees is level) the view is steered into at a distance:
 * level with the books when close, looking down on the room when far.
 */
export function tiltBand(d: number): [number, number] {
  return [lerp(80, 12, smoothstep(1.2, 7, d)) * RAD, lerp(88, 60, smoothstep(12, 45, d)) * RAD];
}

/** Tilt to add to `polar` for a zoom by `k` that ends at distance `d`. Shared out over the zoom, never a snap. */
export function tiltStep(polar: number, d: number, k: number) {
  const [lo, hi] = tiltBand(d);
  const cap = Math.abs(Math.log(k)) * 1.2;
  return clamp(clamp(polar, lo, hi) - polar, -cap, cap);
}

/**
 * Turn (about the vertical) to add to `heading` so a zoom in on a bookcase ends square to its shelves,
 * the short way round. Nothing when zooming out or still far away.
 */
export function yawStep(heading: number, wanted: number, d: number, k: number) {
  if (k >= 1) return 0;
  const diff = Math.atan2(Math.sin(wanted - heading), Math.cos(wanted - heading));
  const cap = -Math.log(k) * 3.5 * (1 - smoothstep(4, 14, d));
  return clamp(diff, -cap, cap);
}

/**
 * Orbit radius for a camera at height `camY` looking along a direction with vertical part `dirY`:
 * out to the shelf-height plane, else as before but never through the floor.
 */
export function pivotDistance(camY: number, dirY: number, prev: number, cap: number) {
  let r = prev;
  if (dirY < -1e-3) {
    const shelf = (camY - PIVOT_Y) / -dirY;
    r = shelf >= MIN_RADIUS ? shelf : Math.min(prev, (camY - FLOOR_Y) / -dirY);
  }
  return clamp(r, MIN_RADIUS, Math.max(cap, MIN_RADIUS));
}

/**
 * How far along a ray on the floor plan, from (x, z) towards (dx, dz), the far side of the rectangle is.
 * Infinity when the ray never crosses it.
 */
export function exitDistance(
  x: number,
  z: number,
  dx: number,
  dz: number,
  box: { min: { x: number; z: number }; max: { x: number; z: number } },
) {
  let enter = 0;
  let exit = Infinity;
  for (const [p, d, lo, hi] of [
    [x, dx, box.min.x, box.max.x],
    [z, dz, box.min.z, box.max.z],
  ] as const) {
    if (d === 0) {
      if (p < lo || p > hi) return Infinity;
      continue;
    }
    enter = Math.max(enter, Math.min((lo - p) / d, (hi - p) / d));
    exit = Math.min(exit, Math.max((lo - p) / d, (hi - p) / d));
  }
  return exit >= enter ? exit : Infinity;
}

/**
 * Distance from the look-at point at which every point is in view. Points are relative to the look-at
 * point in camera axes (x right, y up, z towards the camera); tanX and tanY are the half-view tangents.
 */
export function fitDistance(points: { x: number; y: number; z: number }[], tanX: number, tanY: number) {
  return Math.max(...points.map((p) => p.z + Math.max(Math.abs(p.x) / tanX, Math.abs(p.y) / tanY)));
}

/** A bookcase seen from above: centre, heading, half sizes, and the height a camera has to clear. */
export interface Solid {
  x: number;
  z: number;
  cos: number;
  sin: number;
  hw: number;
  hd: number;
  top: number;
}

/**
 * Height the camera must keep at (x, z) so it passes over a bookcase instead of through it.
 * Rises smoothly within `soft` metres of a case, so the camera glides up rather than popping.
 */
export function liftOver(x: number, z: number, solids: Solid[], margin = 0.15, soft = 0.4) {
  let h = 0;
  for (const s of solids) {
    const dx = x - s.x;
    const dz = z - s.z;
    const u = Math.abs(dx * s.cos - dz * s.sin) - s.hw;
    const v = Math.abs(dx * s.sin + dz * s.cos) - s.hd;
    if (u >= soft || v >= soft) continue;
    const out = Math.hypot(Math.max(u, 0), Math.max(v, 0));
    h = Math.max(h, s.top * (1 - smoothstep(margin, soft, out)));
  }
  return h;
}

/**
 * Looking back from a point on a shelf at (x, y, z) along (dx, dz), where a reader would stand: how far,
 * up to `dist`, the floor is free of anything that tall.
 */
export function sightline(x: number, y: number, z: number, dx: number, dz: number, dist: number, solids: Solid[]) {
  for (let t = 0.2; t < dist + 0.1; t += 0.1) {
    const reach = Math.min(t, dist);
    if (liftOver(x + dx * reach, z + dz * reach, solids, 0, 0.05) > y) return reach;
  }
  return dist;
}

/**
 * How far out from the centre of a case, up to `dist`, nothing stands before its shelves or their neighbours:
 * no furniture, no other case, no wall. What lies beyond is in the way of a camera at `dist`.
 */
export function clearAhead(
  col: { center: Point; front: Point; width: number; depth: number; height: number },
  dist: number,
  others: Solid[],
  inside: (x: number, z: number) => boolean,
) {
  const { center, front } = col;
  let free = dist;
  for (const across of [0, -0.35, 0.35, -0.9, 0.9, -1.4, 1.4, -1.9, 1.9]) {
    // To the sides, start out in the aisle: the cases next to this one are no obstacle
    const start = Math.abs(across) < 0.5 ? 0 : 0.9;
    if (free <= start) continue;
    const x = center.x + front.z * across + front.x * start;
    const z = center.z - front.x * across + front.z * start;
    free = start + sightline(x, col.height / 2, z, front.x, front.z, free - start, others);
    for (let t = col.depth; start + t < free; t += 0.1) if (!inside(x + front.x * t, z + front.z * t)) free = start + t;
  }
  // Trim and end panels stick out of the boxes the cases are taken for
  return free < dist ? Math.max(free - 0.3, col.depth / 2 + 0.4) : dist;
}

type Point = { x: number; z: number };

/** Further than a finger trembles: a press has become a drag. */
export function dragged(start: { x: number; y: number }, x: number, y: number) {
  return Math.hypot(x - start.x, y - start.y) > 6;
}

/**
 * Where the plan is looked at so that `points` fill a canvas of `w` by `h` pixels, less `pad` for what stands
 * on its edges. Never closer than `least` metres across. `m` is metres per pixel.
 */
export function planFrame(
  points: Point[],
  w: number,
  h: number,
  pad: { left: number; right: number; top: number; bottom: number },
  least = 10,
) {
  const xs = points.map((p) => p.x);
  const zs = points.map((p) => p.z);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const across = Math.max(80, w - pad.left - pad.right);
  const down = Math.max(80, h - pad.top - pad.bottom);
  const m = Math.max((x1 - x0) / across, (z1 - z0) / down, least / Math.min(across, down));
  return {
    m,
    x: (x0 + x1) / 2 - ((pad.left - pad.right) / 2) * m,
    z: (z0 + z1) / 2 - ((pad.top - pad.bottom) / 2) * m,
  };
}

type Pixel = { x: number; y: number };
/** A box on the screen: its centre and size. */
export type Box = Pixel & { w: number; h: number };

/** Whether the line from `a` to `b` runs through a box. */
export function crosses(a: Pixel, b: Pixel, box: Box) {
  let enter = 0;
  let exit = 1;
  for (const [p, d, mid, half] of [
    [a.x, b.x - a.x, box.x, box.w / 2],
    [a.y, b.y - a.y, box.y, box.h / 2],
  ] as const) {
    if (!d) {
      if (Math.abs(p - mid) > half) return false;
      continue;
    }
    const t0 = (mid - half - p) / d;
    const t1 = (mid + half - p) / d;
    enter = Math.max(enter, Math.min(t0, t1));
    exit = Math.min(exit, Math.max(t0, t1));
  }
  return enter <= exit;
}

/**
 * Centre of a label of `w` by `h` pixels for the spot `at`: above it by `gap`, as near as it can be without
 * lying on the route or on another box, inside a canvas of `width` pixels.
 */
export function labelSpot(
  at: Pixel,
  { w, h }: { w: number; h: number },
  gap: number,
  route: Pixel[],
  taken: Box[],
  width: number,
): Pixel {
  const within = (x: number) => clamp(x, w / 2 + 8, Math.max(w / 2 + 8, width - w / 2 - 8));
  const first = { x: within(at.x), y: at.y - gap - h / 2 };
  const clear = ({ x, y }: Pixel) => {
    const box = { x, y, w: w + 12, h: h + 12 };
    return (
      y - h / 2 > 8 &&
      !route.some((b, i) => i > 0 && crosses(route[i - 1]!, b, box)) &&
      !taken.some((t) => Math.abs(t.x - x) < (t.w + box.w) / 2 && Math.abs(t.y - y) < (t.h + box.h) / 2)
    );
  };
  const spots = [0, 40, -40, 80, -80, 120, -120, 160, -160].flatMap((dx) =>
    Array.from({ length: 10 }, (_, i) => ({ x: within(at.x + dx), y: first.y - i * 16 })),
  );
  const far = (p: Pixel) => Math.hypot(p.x - first.x, p.y - first.y);
  return spots.sort((a, b) => far(a) - far(b)).find(clear) ?? first;
}

/** The walk grid with every cell marked that cannot be walked to from `start`. */
export function shutOff(blocked: Uint8Array, cols: number, start: [number, number]) {
  const shut = new Uint8Array(blocked.length).fill(1);
  const open = [start[1] * cols + start[0]];
  while (open.length) {
    const k = open.pop()!;
    if (!shut[k] || blocked[k]) continue;
    shut[k] = 0;
    if (k % cols > 0) open.push(k - 1);
    if (k % cols < cols - 1) open.push(k + 1);
    if (k >= cols) open.push(k - cols);
    if (k + cols < blocked.length) open.push(k + cols);
  }
  return shut;
}
