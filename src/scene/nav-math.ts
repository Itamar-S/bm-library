// Navigation maths with no three.js in it, so every rule can be tested on its own.

const RAD = Math.PI / 180;
type Point = { x: number; z: number };
type Pixel = { x: number; y: number };

/** The map views turn and tilt about points at mid-shelf height. */
export const PIVOT_Y = 1.1;
/** Height of the eyes of someone walking through. */
export const EYE = 1.6;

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

export const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

export function smoothstep(a: number, b: number, x: number) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Eases in and out with no jolt at either end. */
export const ease = (t: number) => smoothstep(0, 1, t);

/** `to` turned by whole circles, so that going there from `from` is the short way round. */
export const nearTurn = (from: number, to: number) => to + Math.round((from - to) / (2 * Math.PI)) * 2 * Math.PI;

/**
 * Where the camera is: `dist` back from a point, at `turn` about the vertical (0 looks north) and `tilt` from
 * looking straight down. On the maps the point lies at shelf height. On a walk it is the eye, and `dist` is 0.
 */
export interface Pose {
  x: number;
  y: number;
  z: number;
  turn: number;
  tilt: number;
  dist: number;
  lens: number;
}

/** On the way down to the floor the view keeps to a point this far ahead of where it will stand. */
const AHEAD = 1.5;

/**
 * From a map (`t` 0) down to where one stands (`t` 1). The middle of the view goes over the floor from what the map
 * showed to what is ahead of the reader, so the building never leaves the picture, and the last part is straight down:
 * never through the shelves beside a narrow aisle.
 */
export function dive(map: Pose, foot: Pose, t: number): Pose {
  const over = ease(clamp(t / 0.75, 0, 1));
  const fall = ease(clamp((t - 0.1) / 0.9, 0, 1));
  const [out, down] = [AHEAD * Math.sin(foot.tilt), AHEAD * Math.cos(foot.tilt)];
  const turn = lerp(map.turn, foot.turn, over);
  const back = lerp(map.dist * Math.sin(map.tilt), out, over);
  // By an even share of what is left, or the last metres would pass in a blink
  const high = map.dist * Math.cos(map.tilt) + 2;
  const above = high * ((down + 2) / high) ** fall - 2;
  return {
    x: lerp(map.x, foot.x - Math.sin(foot.turn) * out, over) + Math.sin(turn) * back,
    y: lerp(map.y, foot.y - down, over) + above,
    z: lerp(map.z, foot.z - Math.cos(foot.turn) * out, over) + Math.cos(turn) * back,
    turn,
    tilt: Math.atan2(back, above),
    dist: 0,
    lens: map.lens * (foot.lens / map.lens) ** ease(t),
  };
}

// ---------------------------------------------------------------- wheels and trackpads

/** What a wheel event says. `legacy` is wheelDeltaY: multiples of 120 for a notched wheel. */
export interface WheelSample {
  dx: number;
  dy: number;
  mode: number;
  ctrl: boolean;
  legacy: number;
  t: number;
}
export type WheelKind = "wheel" | "pan" | "pinch";
/** What was seen before: a gesture never changes device halfway, and a device that gave itself away is remembered. */
export interface WheelMemory {
  kind: "wheel" | "pan";
  t: number;
  dy: number;
}
export const wheelMemory = (): WheelMemory => ({ kind: "pan", t: -Infinity, dy: 0 });

/** A pause this long (ms) ends a swipe. Trackpads report every frame, inertia included. */
const SWIPE_GAP = 150;
/** Events further apart than this (ms) are steps of a wheel, not frames of a swipe. */
const STEP_GAP = 45;

/** Whole notches, where the event itself says so. Trackpads report exactly three times their pixels instead. */
function notches({ dy, legacy }: WheelSample) {
  return legacy && legacy % 120 === 0 && Math.abs(legacy + 3 * dy) > 1 ? -legacy / 120 : 0;
}

/**
 * Browsers report a mouse wheel and a trackpad swipe as the same event. Tells them apart, best evidence first:
 * units of lines, sideways motion, whole notches, the gesture in progress, then size and rhythm.
 */
export function wheelInput(e: WheelSample, memory: WheelMemory): WheelKind {
  if (e.ctrl) return notches(e) || e.mode ? "wheel" : "pinch";
  const gap = e.t - memory.t;
  const swiping = gap < SWIPE_GAP && memory.kind === "pan";
  const size = Math.abs(e.dy);
  let kind = memory.kind;
  if (e.mode !== 0) kind = "wheel";
  else if (e.dx) kind = "pan";
  else if (notches(e)) kind = swiping ? "pan" : "wheel";
  else if (e.legacy && Math.abs(e.legacy + 3 * e.dy) <= 1 && size < 80) kind = "pan";
  else if (gap >= SWIPE_GAP && size >= 80) kind = "wheel";
  // Small steps of one size, apart in time: a fine-grained wheel. A swipe comes every frame, in sizes that vary
  else if (gap >= STEP_GAP && size >= 4 && size === Math.abs(memory.dy)) kind = "wheel";
  memory.kind = kind;
  memory.t = e.t;
  memory.dy = e.dy;
  return kind;
}

/** Zoom per notch of a wheel, as a power of e. */
const NOTCH = 0.2;

/** Zoom factor of a wheel event or a trackpad pinch: the same for a notch in any browser, two notches at most. */
export function wheelFactor(e: WheelSample) {
  const steps = notches(e) || (e.mode === 1 ? e.dy / 3 : e.mode === 2 ? e.dy : e.dy / 100);
  // A pinch arrives as a hundred times the logarithm of its scale
  const pinch = e.ctrl && e.mode === 0 && !notches(e) && Math.abs(e.dy) < 80;
  return Math.exp(pinch ? e.dy / 100 : clamp(steps, -2, 2) * NOTCH);
}

// ---------------------------------------------------------------- two fingers

/**
 * What two fingers are doing, from where they came down to where they are: moving side by side (`level` across
 * the screen or `upright` along it) or pinching and twisting. Null until it shows.
 */
export function twoFingers(from: readonly [Pixel, Pixel], to: readonly [Pixel, Pixel]) {
  const [a, b] = [0, 1].map((i) => ({ x: to[i]!.x - from[i]!.x, y: to[i]!.y - from[i]!.y })) as [Pixel, Pixel];
  const [la, lb] = [Math.hypot(a.x, a.y), Math.hypot(b.x, b.y)];
  // Pixels report one at a time: wait for the other, unless it clearly stays put
  if (Math.max(la, lb) < 8 || (Math.min(la, lb) < 5 && Math.max(la, lb) < 22)) return null;
  const together = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const apart = Math.hypot(a.x - b.x, a.y - b.y) / 2;
  if (apart > 0.5 * Math.hypot(together.x, together.y)) return "pinch";
  return Math.abs(together.y) > 1.5 * Math.abs(together.x) ? "upright" : "level";
}

/**
 * Distance from the look-at point at which every point is in view. Points are relative to the look-at
 * point in camera axes (x right, y up, z towards the camera); tanX and tanY are the half-view tangents.
 */
export function fitDistance(points: { x: number; y: number; z: number }[], tanX: number, tanY: number) {
  return Math.max(...points.map((p) => p.z + Math.max(Math.abs(p.x) / tanX, Math.abs(p.y) / tanY)));
}

// ---------------------------------------------------------------- walking

/**
 * Something that stands on the floor, seen from above: a box of half sizes `hw` by `hd` about (x, z), its
 * corners rounded off by `round`. With `arc`, a piece of a ring about (x, z) instead: `hd` is half its
 * thickness, and (cos, sin) points at its middle.
 */
export interface Solid {
  x: number;
  z: number;
  cos: number;
  sin: number;
  hw: number;
  hd: number;
  round?: number;
  arc?: { r: number; half: number };
  /** Reaches up to the eye, or nearly: it hides what is behind it, and one keeps further from it. */
  tall: boolean;
}

/** The floor to walk on. */
export interface Ground {
  outline: readonly (readonly [number, number])[];
  solids: Solid[];
}

/** How far the eye keeps from things: walls and shelves, and furniture it looks over. */
const CLEAR_TALL = 0.3;
const CLEAR_LOW = 0.12;

/** Distance from a solid (negative inside it) and the way straight out of it. */
export function gap(s: Solid, x: number, z: number) {
  const dx = x - s.x;
  const dz = z - s.z;
  if (s.arc) {
    const { r, half } = s.arc;
    const along = dx * s.cos + dz * s.sin;
    const across = dz * s.cos - dx * s.sin;
    const turn = Math.atan2(across, along);
    const far = Math.hypot(dx, dz) || 1e-9;
    if (Math.abs(turn) <= half) {
      const out = far >= r ? 1 : -1;
      return { d: Math.abs(far - r) - s.hd, nx: (out * dx) / far, nz: (out * dz) / far };
    }
    // Past an end: from the straight edge that closes it
    const end = Math.atan2(s.sin, s.cos) + Math.sign(turn) * half;
    const [ex, ez] = [Math.cos(end), Math.sin(end)];
    const t = clamp(dx * ex + dz * ez, r - s.hd, r + s.hd);
    const [ox, oz] = [dx - ex * t, dz - ez * t];
    const d = Math.hypot(ox, oz) || 1e-9;
    return { d, nx: ox / d, nz: oz / d };
  }
  const round = s.round ?? 0;
  const u = dx * s.cos - dz * s.sin;
  const v = dx * s.sin + dz * s.cos;
  const ou = Math.abs(u) - s.hw + round;
  const ov = Math.abs(v) - s.hd + round;
  let [nu, nv, d] = [0, 0, 0];
  if (ou > 0 && ov > 0) {
    d = Math.hypot(ou, ov);
    [nu, nv] = [ou / d, ov / d];
  } else if (ou > ov) [nu, d] = [1, ou];
  else [nv, d] = [1, ov];
  if (u < 0) nu = -nu;
  if (v < 0) nv = -nv;
  return { d: d - round, nx: nu * s.cos + nv * s.sin, nz: nv * s.cos - nu * s.sin };
}

/** Distance from the nearest wall of the outline (negative outside it) and the way into the room. */
export function wallGap(outline: Ground["outline"], x: number, z: number) {
  let best = Infinity;
  let [nx, nz] = [0, 0];
  let inside = false;
  outline.forEach(([ax, az], i) => {
    const [bx, bz] = outline[(i + 1) % outline.length]!;
    if (az > z !== bz > z && x < ax + ((z - az) * (bx - ax)) / (bz - az)) inside = !inside;
    const t = clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2), 0, 1);
    const [ox, oz] = [x - ax - t * (bx - ax), z - az - t * (bz - az)];
    const d = Math.hypot(ox, oz);
    if (d < best) [best, nx, nz] = [d, ox / (d || 1), oz / (d || 1)];
  });
  return inside ? { d: best, nx, nz } : { d: -best, nx: -nx, nz: -nz };
}

/** The tightest spot round a point: room left there (negative: too close) and the way out of it. */
export function room(ground: Ground, x: number, z: number) {
  const wall = wallGap(ground.outline, x, z);
  let best = { ...wall, d: wall.d - CLEAR_TALL };
  for (const s of ground.solids) {
    const keep = s.tall ? CLEAR_TALL : CLEAR_LOW;
    const reach = s.arc ? s.arc.r + s.hd : Math.hypot(s.hw, s.hd);
    if (Math.hypot(x - s.x, z - s.z) - reach - keep > best.d) continue;
    const g = gap(s, x, z);
    if (g.d - keep < best.d) best = { ...g, d: g.d - keep };
  }
  return best;
}

export const canStand = (ground: Ground, x: number, z: number) => room(ground, x, z).d > -1e-3;

/** Walks from one point towards another, along whatever is in the way rather than through it. */
export function slide(ground: Ground, from: Point, to: Point): Point {
  const steps = Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) / 0.08);
  let { x, z } = from;
  for (let i = 0; i < steps; i++) {
    let nx = x + (to.x - from.x) / steps;
    let nz = z + (to.z - from.z) / steps;
    for (let k = 0; k < 6; k++) {
      const tight = room(ground, nx, nz);
      if (tight.d >= 0) break;
      nx += tight.nx * (1e-4 - tight.d);
      nz += tight.nz * (1e-4 - tight.d);
    }
    if (!canStand(ground, nx, nz)) break; // a corner: this is as far as it goes
    [x, z] = [nx, nz];
  }
  return { x, z };
}

/** The nearest point one can stand at. */
export function standNear(ground: Ground, x: number, z: number): Point {
  for (let r = 0; r < 12; r += 0.1) {
    const n = Math.max(1, Math.ceil((2 * Math.PI * r) / 0.15));
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      const p = { x: x + r * Math.cos(a), z: z + r * Math.sin(a) };
      if (canStand(ground, p.x, p.z)) return p;
    }
  }
  return { x, z };
}

/** How far one sees from a point along (dx, dz), up to `max`, before something tall or a wall is in the way. */
export function sight(ground: Ground, { x, z }: Point, dx: number, dz: number, max: number) {
  // Only nearby solids can touch this short line of sight, whichever way a case faces.
  const tall = ground.solids.filter((s) => {
    const reach = max + (s.arc?.r ?? s.hw) + s.hd;
    return s.tall && Math.abs(s.x - x) <= reach && Math.abs(s.z - z) <= reach;
  });
  for (let t = 0; t < max; t += 0.1) {
    const [px, pz] = [x + dx * t, z + dz * t];
    if (wallGap(ground.outline, px, pz).d < 0 || tall.some((s) => gap(s, px, pz).d < 0)) return t;
  }
  return max;
}

/**
 * Where to stand to look at a case: as far back as `wanted` (metres from its face) where the aisle leaves
 * room for that, else off to one side, along the aisle.
 */
export function standBefore(
  ground: Ground,
  col: { center: Point; front: Point; depth: number },
  wanted: number,
): Point {
  const { center, front, depth } = col;
  const face = { x: center.x + front.x * (depth / 2 + 0.04), z: center.z + front.z * (depth / 2 + 0.04) };
  // All candidate sight lines and standing positions fit inside this one neighbourhood.
  const nearby = {
    outline: ground.outline,
    solids: ground.solids.filter((s) => {
      const reach = wanted + (s.arc?.r ?? s.hw) + s.hd + CLEAR_TALL;
      return Math.abs(s.x - face.x) <= reach && Math.abs(s.z - face.z) <= reach;
    }),
  };
  let best: Point | null = null;
  let top = -Infinity;
  for (let deg = 0; deg <= 50; deg += 10)
    for (const side of deg ? [1, -1] : [1]) {
      const penalty = 0.1 * (deg / 50) ** 2;
      if (best && top >= 1 - penalty) return best;
      const a = side * deg * RAD;
      const dx = front.x * Math.cos(a) + front.z * Math.sin(a);
      const dz = front.z * Math.cos(a) - front.x * Math.sin(a);
      for (let d = sight(nearby, face, dx, dz, wanted); d > 0.3; d -= 0.05) {
        const p = { x: face.x + dx * d, z: face.z + dz * d };
        const score = d / wanted - penalty;
        if (score <= top) break; // closer points on this line score even less
        if (!canStand(nearby, p.x, p.z)) continue;
        [best, top] = [p, score];
        break;
      }
    }
  return best ?? standNear(ground, face.x + front.x * 0.7, face.z + front.z * 0.7);
}

// ---------------------------------------------------------------- the map views

/** The outer corners of a floor plan, in order round it: a shape with no recesses for a view to catch on. */
export function hull(points: readonly (readonly [number, number])[]) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: typeof sorted) => {
    const out: typeof sorted = [];
    for (const p of list) {
      for (; out.length > 1; out.pop()) {
        const [a, b] = [out.at(-2)!, out.at(-1)!];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
      }
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** How far over the outline the middle of a map may go. */
const MAP_MARGIN = 1;

/**
 * Holds the middle of a map view over the building. Zoomed in, it may go anywhere over `outer` (a convex
 * outline about `middle`). The more of the building is in view (`zoomedOut`, 0 to 1), the closer it stays to
 * `home`, from where all of it shows.
 */
export function holdOver(outer: Ground["outline"], middle: Point, home: Point, zoomedOut: number, at: Point): Point {
  const reach = clamp(1.15 - zoomedOut, 0.3, 1);
  const t = (reach - 0.3) / 0.7;
  const [cx, cz] = [lerp(home.x, middle.x, t), lerp(home.z, middle.z, t)];
  const [x, z] = [(at.x - cx) / reach + middle.x, (at.z - cz) / reach + middle.z];
  const wall = wallGap(outer, x, z);
  if (wall.d >= -MAP_MARGIN) return at;
  const push = -MAP_MARGIN - wall.d;
  return { x: at.x + wall.nx * push * reach, z: at.z + wall.nz * push * reach };
}

/** Further than a hand trembles: a press has become a drag. */
export function dragged(start: Pixel, x: number, y: number, slop = 6) {
  return Math.hypot(x - start.x, y - start.y) > slop;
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
