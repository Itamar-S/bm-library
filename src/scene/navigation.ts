// Getting around the library.
//
// Three views, one button that goes round them (on the canvas, or O). Esc leads back to the overview:
//
//   Overview  The whole building as a model on a table, fitted to the part of the canvas the search panel
//             leaves free. The camera floats above it, and the building cannot be lost: it stays in the frame.
//   Explore   A walk among the shelves at eye level. The camera stands on free floor, inside the walls, and
//             goes along whatever is in its way. Searching for a book lands here, in the aisle facing it.
//   Plan      The floor plan: straight down, north up, through a lens so long that it reads as flat. Moves
//             like the overview, never tilts or turns. A search stays in it: the way from the entrance to the
//             case is brought into view.
//
// The same hands do the same thing in each of them:
//
//   move      left drag, one finger, two fingers on a trackpad, arrows or WASD
//   zoom      wheel, pinch, double tap, + and -       on what is under the pointer. In the walk: steps there
//   turn      the mouse moved with Shift held, right or middle drag, two fingers twisting, Q and E
//   tilt      the same, two fingers up or down, Page Up and Page Down
//
// A click or a tap on a case says which shelves it has.
//
// How it holds together: input only ever changes `goal`, a pose that `hold` keeps valid for the view. The
// camera follows it, smoothed by averages alone, so it neither overshoots nor leaves what is valid on the
// way. A flight blends from where the camera was to the goal. Taking over in mid-flight holds the pose of that
// moment to the same rules, so a transition cannot be left half done.

import { Box3, type InstancedMesh, type PerspectiveCamera, Raycaster, Vector3 } from "three";
import { DEPTH, RADIUS, SWEEP, chairs, copier, carrels, endPanel, islands, reception, study } from "./model/room";
import type { Column } from "./model/room";
import {
  BASE_FOV,
  EYE,
  PIVOT_Y,
  PLAN_FOV,
  canStand,
  clamp,
  columnDistance,
  dragged,
  ease,
  exploreFov,
  fitDistance,
  halfTan,
  holdOver,
  hull,
  lensZoom,
  lerp,
  nearTurn,
  planFrame,
  sight,
  slide,
  standBefore,
  standNear,
  twoFingers,
  wheelFactor,
  wheelInput,
  wheelMemory,
  type Ground,
  type NavMode,
  type Solid,
} from "./nav-math";

/** What navigation needs to know about a bookcase. */
export interface NavCase {
  center: Vector3;
  width: number;
  depth: number;
  height: number;
  front: Vector3;
}

interface World<C> {
  floor: Box3;
  ground: Ground;
  /** one box per case, in the order of `cases` */
  hitMesh: InstancedMesh;
  cases: C[];
}

/**
 * Where the camera is: `dist` back from a point, at `turn` about the vertical (0 looks north) and `tilt` from
 * looking straight down. On the maps the point lies at shelf height. On a walk it is the eye, and `dist` is 0.
 */
interface Pose {
  x: number;
  y: number;
  z: number;
  turn: number;
  tilt: number;
  dist: number;
  lens: number;
}
const AXES = ["x", "y", "z", "turn", "tilt", "dist", "lens"] as const;

interface Flight {
  from: Pose;
  t: number;
  seconds: number;
  /** Through the air, over the cases, by this much more than its ends are high. Null: straight. */
  hop: number | null;
  /** The way to a valid pose after an interruption: what comes next does not interrupt it again. */
  landing: boolean;
}

const RAD = Math.PI / 180;
/** The camera of the maps stays above the walls: no lower than this. */
const MAP_LOW = 4.2;
const MAP_NEAR = 6;
const MAP_TILT = [12 * RAD, 66 * RAD] as const;
const PLAN_NEAR = 24; // about two cases across
/** Looking ahead, and a little down: more shelves than ceiling. */
const LEVEL = 86 * RAD;
const WALK_TILT = [25 * RAD, 125 * RAD] as const;
/** Furthest back one can zoom, as a share of the distance that shows the whole building. */
const FAR = 1.05;

// Seconds of smoothing. The camera trails the goal by twice as much, and is there after about seven times.
const FOLLOW_DRAG = 0.018;
const FOLLOW_KEY = 0.05;
const FOLLOW_ZOOM = 0.045;
/** Seconds in which a flick loses most of its speed. */
const COAST = 0.11;
const PINCH_MIN = 24; // fingers closer than this (crossing) do not zoom: the ratio explodes
/** Fingers twist a little in every pinch. From here on it is meant. */
const TWIST_SLOP = 8 * RAD;
/** Radians of turn for a drag as long as the canvas is high. */
const ORBIT = 1.1 * Math.PI;
const WALK_SPEED = 2.4; // metres per second, with the keys

/** Held keys: [right, forward, zoom in, turn, tilt]. Physical keys, so they work in any keyboard layout. */
const KEYS: Record<string, readonly [number, number, number, number, number?]> = {
  ArrowLeft: [-1, 0, 0, 0],
  KeyA: [-1, 0, 0, 0],
  ArrowRight: [1, 0, 0, 0],
  KeyD: [1, 0, 0, 0],
  ArrowUp: [0, 1, 0, 0],
  KeyW: [0, 1, 0, 0],
  ArrowDown: [0, -1, 0, 0],
  KeyS: [0, -1, 0, 0],
  Equal: [0, 0, 1, 0],
  NumpadAdd: [0, 0, 1, 0],
  Minus: [0, 0, -1, 0],
  NumpadSubtract: [0, 0, -1, 0],
  PageUp: [0, 0, 0, 0, 1],
  PageDown: [0, 0, 0, 0, -1],
  KeyQ: [0, 0, 0, -1],
  KeyE: [0, 0, 0, 1],
};

const prefersReducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The direction a pose looks in. */
const heading = ({ turn, tilt }: Pose) =>
  new Vector3(-Math.sin(turn) * Math.sin(tilt), -Math.cos(tilt), -Math.cos(turn) * Math.sin(tilt));
const eyeOf = (p: Pose) => new Vector3(p.x, p.y, p.z).addScaledVector(heading(p), -p.dist);

export class Navigation<C extends NavCase> {
  mode: NavMode = "overview";
  onMode: ((mode: NavMode) => void) | null = null;
  /** The case the view rests by while exploring (null: on the map, or out in the open). */
  onWhere: ((col: C | null) => void) | null = null;
  /** A tap on a case (null: on nothing, or a gesture began). Canvas coordinates. */
  onTap: ((col: C | null, at: { x: number; y: number }) => void) | null = null;

  /** Where the camera is going, where it is, and the halfway average that makes it set off gently. */
  private goal: Pose = { x: 0, y: PIVOT_Y, z: 0, turn: 0, tilt: 1, dist: 40, lens: 1 };
  private mid: Pose = { ...this.goal };
  private pose: Pose = { ...this.goal };
  private flight: Flight | null = null;
  private follow = FOLLOW_DRAG;
  private moving = false;
  /** The pose was set outright: draw it, though nothing moves. */
  private placed = true;

  private where: C | null = null;
  private ray = new Raycaster();
  private size = { w: 1, h: 1 };
  /** Where the canvas is on the page, read when it is resized: never in the middle of a gesture. */
  private rect = { left: 0, top: 0 };
  private insets = { right: 0, bottom: 0 };
  /** The insets as drawn: they ease, so the picture slides over when the sheet moves. */
  private offset = { right: 0, bottom: 0 };
  /** The outline without its recesses, and its middle. */
  private outer: [number, number][];
  private middleOf: { x: number; z: number };
  private corners: Vector3[];
  /** The building with its labels: the camera's near plane stays short of it. */
  private shell: Box3;
  /** Keep a fitted view framed across rotation and sheet changes until the reader takes control. */
  private refit: (() => void) | null = null;
  private started = false;
  private keys = new Set<string>();
  /** The point a burst of zoom steps holds on to: the picture lags the wheel, the point must not change. */
  private anchor: { x: number; y: number; t: number; g: Vector3; col: C | null } | null = null;
  /** A flick that still carries the last drag on. */
  private coast: { vx: number; vy: number; move: (dx: number, dy: number) => void } | null = null;
  /** Lets go of every pointer, and takes hold again where they are. Set by bindPointer. */
  private letGo = () => {};
  private regrip = () => {};
  private input = new AbortController();
  private tapTimer = 0;

  constructor(
    private camera: PerspectiveCamera,
    private el: HTMLElement,
    private world: World<C>,
    private onChange: () => void,
  ) {
    const { outline } = world.ground;
    this.outer = hull(outline).map(([x, z]) => [x, z]);
    const { x, z } = world.floor.getCenter(new Vector3());
    this.middleOf = { x, z };
    this.corners = [-0.32, 3.1].flatMap((y) => outline.map(([px, pz]) => new Vector3(px, y, pz)));
    this.shell = world.floor.clone().expandByScalar(1.5);
    this.shell.max.y = 8;
    camera.rotation.order = "YXZ";
    this.bindPointer();
  }

  // ---------------------------------------------------------------- the views

  /** The whole library, long side along the long side of the free canvas. */
  overview(animate = true) {
    this.setMode("overview");
    const { x, y } = this.fitTan(BASE_FOV);
    const aspect = x / y;
    const [bx, by, bz] = aspect > 1.55 ? [1, 1.55, 0.16] : [0.15, clamp(0.82 / aspect, 0.47, 1.65), 1];
    const turn = Math.atan2(bx, bz);
    const tilt = Math.atan2(Math.hypot(bx, bz), by);
    this.go({ ...this.whole(turn, tilt), y: PIVOT_Y, turn, tilt, lens: 1 }, animate);
    this.refit = () => this.overview(this.started);
  }

  /** The floor plan, all of it, in the free part of the canvas. */
  plan(animate = true) {
    this.setMode("plan");
    this.go({ ...this.whole(0, 0), y: PIVOT_Y, turn: 0, tilt: 0, lens: lensZoom(PLAN_FOV) }, animate);
    this.refit = () => this.plan(this.started);
  }

  /** The part of the floor plan these points are in, with room round it for the labels and the controls. */
  planTo(points: Vector3[], animate = true) {
    this.setMode("plan");
    const { w, h } = this.size;
    const pad = { left: 24, right: 96, top: 76, bottom: 78 };
    const { m, x, z } = planFrame(points, w - this.insets.right, h - this.insets.bottom, pad);
    const dist = Math.min((m * h) / (2 * halfTan(PLAN_FOV)), this.whole(0, 0).dist);
    this.go({ x, z, y: PIVOT_Y, dist, turn: 0, tilt: 0, lens: lensZoom(PLAN_FOV) }, animate);
    this.refit = () => this.planTo(points, this.started);
  }

  /** Down onto the floor: to the spot the map was zoomed in on, else just inside the entrance, facing the room. */
  explore(door: { x: number; z: number; turn: number }, animate = true) {
    if (this.mode === "explore") return;
    const from = this.goal;
    const zoomedIn = !this.refit && from.dist < 0.6 * this.whole(from.turn, from.tilt).dist;
    this.setMode("explore");
    const { ground } = this.world;
    const spot = zoomedIn ? standNear(ground, from.x, from.z) : door;
    let { turn } = zoomedIn ? from : door;
    if (zoomedIn) {
      // The way the map faces, or as near to it as there is something to see
      const open = (a: number) => Math.min(4, sight(ground, spot, -Math.sin(a), -Math.cos(a), 4));
      const ways = [0, 30, -30, 60, -60, 90, -90, 135, -135, 180].map((deg) => turn + deg * RAD);
      turn = ways.reduce((best, a) => (open(a) > open(best) + 0.5 ? a : best));
    }
    this.go(this.standing(spot, turn, LEVEL), animate);
  }

  /** In the aisle before a case, as much of it in view as the aisle allows, with the height `y` among it. */
  inspectCase(col: C, y = col.height / 2, animate = true) {
    this.setMode("explore");
    const tan = this.viewTan(this.walkLens());
    const face = col.depth / 2;
    const wanted = columnDistance(col.width, col.height, tan.x, tan.y);
    const spot = standBefore(this.world.ground, col, wanted);
    const to = { x: col.center.x + col.front.x * face - spot.x, z: col.center.z + col.front.z * face - spot.z };
    const away = Math.hypot(to.x, to.z);
    const half = away * tan.y * 0.85;
    const at = half * 2 > col.height ? col.height / 2 : clamp(y, half, col.height - half);
    this.go(this.standing(spot, Math.atan2(-to.x, -to.z), Math.atan2(away, EYE - at)), animate);
    this.refit = () => this.inspectCase(col, y, this.started);
  }

  /** Several cases at once, on the model, from the side their books face. */
  frameGroup(cols: C[], animate = true) {
    this.setMode("overview");
    const box = new Box3();
    for (const col of cols) box.expandByPoint(col.center);
    const c = box.getCenter(new Vector3());
    const r = Math.max(2.5, box.getSize(new Vector3()).length() / 2 + 1);
    const front = cols.reduce((a, col) => a.add(col.front), new Vector3()).divideScalar(cols.length);
    const turn = front.lengthSq() > 0.1 ? Math.atan2(front.x, front.z) : 0.15;
    const tan = this.viewTan(1);
    const dist = r / Math.sin(Math.atan(Math.min(tan.x, tan.y)));
    this.go({ x: c.x, y: PIVOT_Y, z: c.z, turn, tilt: 52 * RAD, dist, lens: 1 }, animate);
    this.refit = () => this.frameGroup(cols, this.started);
  }

  /** One step in (k below 1) or out, on the middle of the free canvas. */
  zoomBy(k: number) {
    const m = this.middle();
    this.zoomAt(m.x, m.y, k, 0.07);
  }

  private setMode(mode: NavMode) {
    this.refit = this.anchor = this.coast = null;
    if (mode === this.mode) return;
    this.mode = mode;
    this.onMode?.(mode);
    if (mode !== "explore") this.locate();
  }

  private standing(at: { x: number; z: number }, turn: number, tilt: number): Pose {
    return { x: at.x, y: EYE, z: at.z, turn, tilt, dist: 0, lens: this.walkLens() };
  }

  /** The middle and the distance that fit the whole building into the free canvas, seen from this direction. */
  private whole(turn: number, tilt: number) {
    const tan = this.fitTan(this.mode === "plan" ? PLAN_FOV : BASE_FOV);
    const back = heading({ ...this.goal, turn, tilt }).negate();
    const right = new Vector3(Math.cos(turn), 0, -Math.sin(turn));
    const up = new Vector3().crossVectors(back, right);
    const target = new Vector3(this.middleOf.x, PIVOT_Y, this.middleOf.z);
    const points = this.corners.map((p) => {
      const q = p.clone().sub(target);
      return { x: q.dot(right), y: q.dot(up), z: q.dot(back) };
    });
    // Centre the projected outline, including its recesses and nearer, larger end.
    const shift = (axis: "x" | "y", t: number) => {
      const extent = (sign: number) => Math.max(...points.map((p) => sign * p[axis] + t * p.z));
      return (extent(1) - extent(-1)) / 2;
    };
    const dx = shift("x", tan.x),
      dy = shift("y", tan.y);
    target.addScaledVector(right, dx).addScaledVector(up, dy);
    const along = (PIVOT_Y - target.y) / back.y;
    target.addScaledVector(back, along);
    const dist = fitDistance(
      points.map((p) => ({ x: p.x - dx, y: p.y - dy, z: p.z - along })),
      tan.x * 0.95,
      tan.y * 0.96,
    );
    return { x: target.x, z: target.z, dist };
  }

  /** Names the case in the middle of the view, or the one the reader stands by. */
  private locate() {
    let near: C | null = null;
    if (this.mode === "explore") {
      const eye = eyeOf(this.pose);
      const dir = heading(this.pose).setY(0).normalize();
      this.ray.set(eye.clone().setY(1), dir);
      this.ray.near = 0;
      const hit = this.ray.intersectObject(this.world.hitMesh)[0];
      if (hit && hit.distance < 4) near = this.world.cases[hit.instanceId!] ?? null;
      else {
        let best = 3;
        for (const c of this.world.cases) {
          const d = Math.hypot(c.center.x - eye.x, c.center.z - eye.z);
          if (d < best) [best, near] = [d, c];
        }
      }
    }
    if (near === this.where) return;
    this.where = near;
    this.onWhere?.(near);
  }

  // ---------------------------------------------------------------- what is valid, and getting there

  /** The nearest pose to this one that the view allows. */
  private hold(p: Pose): Pose {
    if (this.mode === "explore") {
      const eye = p.dist ? eyeOf(p) : p;
      const { ground } = this.world;
      const at = canStand(ground, eye.x, eye.z) ? eye : standNear(ground, eye.x, eye.z);
      // Coming down from the air, one looks ahead rather than at the floor
      const tilt = eye.y > EYE + 0.05 ? LEVEL : clamp(p.tilt, ...WALK_TILT);
      return this.standing(at, p.turn, tilt);
    }
    const plan = this.mode === "plan";
    const turn = plan ? nearTurn(p.turn, 0) : p.turn;
    const tilt = plan ? 0 : clamp(p.tilt, ...MAP_TILT);
    const home = this.whole(turn, tilt);
    const lens = plan ? lensZoom(PLAN_FOV) : 1;
    const far = home.dist * FAR;
    const near = plan ? PLAN_NEAR : Math.max(MAP_NEAR, (MAP_LOW - PIVOT_Y) / Math.cos(tilt));
    // From another view the same part of the floor fills as much of the canvas
    const held = { ...p, turn, tilt, lens, dist: clamp((p.dist * lens) / p.lens, Math.min(near, far), far) };
    if (Math.abs(p.y - PIVOT_Y) > 1e-6) {
      // From off the map: what the eye is above, seen from as high up
      const eye = eyeOf(p);
      held.dist = clamp((eye.y - PIVOT_Y) / Math.cos(tilt), Math.min(near, far), far);
      const ahead = heading(held).multiplyScalar(held.dist);
      [held.x, held.y, held.z] = [eye.x + ahead.x, PIVOT_Y, eye.z + ahead.z];
    }
    const at = holdOver(this.outer, this.middleOf, home, held.dist / far, held);
    return { ...held, x: at.x, z: at.z };
  }

  /** A programmed move. It ends at a set time, at the goal exactly. */
  private go(to: Pose, animate: boolean, landing = false) {
    this.goal = { ...to };
    this.coast = this.anchor = null;
    if (!animate || prefersReducedMotion()) return this.arrive();
    const from = { ...this.pose, turn: nearTurn(to.turn, this.pose.turn) };
    const way = Math.hypot(...eyeOf(from).sub(eyeOf(to)).toArray());
    const walks = !from.dist && !to.dist && Math.abs(from.y - to.y) < 0.01;
    const onFoot = walks && this.clearWay(from, to);
    const hop = onFoot || (from.dist && to.dist) ? null : walks ? clamp(way * 0.3, 3, 7) : 0;
    const seconds = landing
      ? clamp(0.25 + way * 0.04, 0.3, 0.8)
      : onFoot
        ? clamp(0.35 + way * 0.12, 0.4, 0.9)
        : hop === null
          ? 0.8
          : 1.15;
    this.flight = { from, t: 0, seconds, hop, landing };
  }

  private clearWay(a: Pose, b: Pose) {
    const end = slide(this.world.ground, a, b);
    return Math.hypot(a.x - b.x, a.z - b.z) < 5 && Math.hypot(end.x - b.x, end.z - b.z) < 0.02;
  }

  private arrive() {
    this.flight = null;
    this.pose = { ...this.goal };
    this.mid = { ...this.goal };
    this.placed = true;
  }

  /** Where a flight is at its time `t` (0 to 1). The goal may still move meanwhile. */
  private airborne({ from, hop }: Flight, t: number): Pose {
    const to = this.goal;
    const e = ease(t);
    const out = { ...to };
    for (const k of AXES) out[k] = lerp(from[k], to[k], e);
    if (hop === null) {
      // Between maps of different lenses: grow the picture evenly, not the distance
      if (from.dist && to.dist) {
        out.dist = from.dist * (to.dist / from.dist) ** e;
        out.lens = from.lens * (to.lens / from.lens) ** e;
      }
      return out;
    }
    // Up, over, and straight down: never through the shelves beside a narrow aisle
    const [a, b] = [eyeOf(from), eyeOf(to)];
    const [down, up] = [from.dist > 0, to.dist > 0];
    const over = ease(clamp(down ? t / 0.75 : up ? (t - 0.25) / 0.75 : (t - 0.15) / 0.7, 0, 1));
    const rise = ease(clamp(down ? (t - 0.1) / 0.9 : up ? t / 0.9 : t, 0, 1));
    const arch = Math.sin(Math.PI * t) ** 2;
    out.x = lerp(a.x, b.x, over);
    out.y = lerp(a.y, b.y, rise) + hop * arch;
    out.z = lerp(a.z, b.z, over);
    out.dist = 0;
    if (hop) out.tilt = lerp(out.tilt, Math.min(out.tilt, 55 * RAD), arch);
    return out;
  }

  /**
   * A gesture takes over. A flight ends at the valid pose nearest to where it is: on the maps that is mostly
   * right there, and on a walk the floor underneath. A grab (`dead`) also stops what is still gliding.
   */
  private interrupt(dead = false) {
    this.coast = null;
    clearTimeout(this.tapTimer);
    this.onTap?.(null, { x: 0, y: 0 }); // what a tap showed is about a view that is going away
    if (this.flight?.landing) return;
    if (this.flight) {
      this.refit = null;
      const to = this.hold(this.pose);
      this.flight = null;
      if (AXES.some((k) => Math.abs(to[k] - this.pose[k]) > 1e-3)) this.go(to, true, true);
      else this.goal = to;
      if (!this.flight) this.arrive();
    } else if (dead && this.moving) {
      this.refit = this.anchor = null;
      this.goal = { ...this.pose };
      this.mid = { ...this.pose };
    }
  }

  // ---------------------------------------------------------------- the canvas

  setViewport(w: number, h: number) {
    this.size = { w, h };
    const { left, top } = this.el.getBoundingClientRect();
    this.rect = { left, top };
    this.reframe();
  }

  /** Room the panel or bottom sheet takes over the canvas, so the view centres in what is left. */
  setInsets(right: number, bottom: number) {
    if (right === this.insets.right && bottom === this.insets.bottom) return;
    this.insets = { right, bottom };
    this.reframe();
  }

  private reframe() {
    if (!this.started || prefersReducedMotion()) this.offset = { ...this.insets };
    this.project();
    if (this.refit) this.refit();
    else this.goal = this.hold(this.goal);
    this.regrip();
  }

  private project() {
    const { w, h } = this.size;
    const { right, bottom } = this.offset;
    // A virtual frame wider/taller than the canvas, cropped so its centre is the free area's centre.
    const fw = w + right;
    const fh = h + bottom;
    this.camera.fov = (2 * Math.atan(halfTan(BASE_FOV) * (fh / h)) * 180) / Math.PI;
    this.camera.aspect = fw / fh;
    if (right || bottom) this.camera.setViewOffset(fw, fh, right, bottom, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }

  private free() {
    return { w: Math.max(this.size.w - this.insets.right, 80), h: Math.max(this.size.h - this.insets.bottom, 80) };
  }

  /** Half-view tangents of the free part of the canvas. */
  private viewTan(lens: number) {
    const { w, h } = this.free();
    const tan = halfTan(BASE_FOV) / lens / this.size.h;
    return { x: tan * w, y: tan * h };
  }

  /** The same, clear of the controls below, and as far from the top. */
  private fitTan(fov: number) {
    const { x, y } = this.viewTan(lensZoom(fov));
    return { x, y: y * Math.max(0.45, 1 - 104 / this.free().h) };
  }

  /** A natural lens over the part of the canvas one sees, however much of it the sheet covers. */
  private walkLens() {
    const { w, h } = this.free();
    return (lensZoom(exploreFov(w / h)) * h) / this.size.h;
  }

  /** Middle of the free part of the canvas, in client coordinates. */
  private middle() {
    const { w, h } = this.size;
    const { right, bottom } = this.offset;
    return { x: this.rect.left + (w - right) / 2, y: this.rect.top + (h - bottom) / 2 };
  }

  /** Metres across a pixel, at one metre from the camera. */
  private pixel(lens: number) {
    return (2 * halfTan(BASE_FOV)) / lens / this.size.h;
  }

  /** Direction through a pixel, for a camera at `p`. */
  private through(p: Pose, x: number, y: number) {
    const m = this.middle();
    const u = this.pixel(p.lens);
    const dir = heading(p);
    const right = new Vector3(Math.cos(p.turn), 0, -Math.sin(p.turn));
    const up = new Vector3().crossVectors(right, dir);
    return dir
      .addScaledVector(right, (x - m.x) * u)
      .addScaledVector(up, (m.y - y) * u)
      .normalize();
  }

  /** What is under a pixel: a point on a case, else on the floor (or at shelf height, seen from the maps). */
  private pick(x: number, y: number): { point: Vector3; col: C | null } {
    const eye = eyeOf(this.pose);
    const dir = this.through(this.pose, x, y);
    this.ray.set(eye, dir);
    this.ray.near = this.camera.near;
    const hit = this.ray.intersectObject(this.world.hitMesh)[0];
    if (hit) return { point: hit.point, col: this.world.cases[hit.instanceId!] ?? null };
    const walks = this.mode === "explore";
    // Near the horizon the floor runs off to infinity
    const drop = Math.max(-dir.y, walks ? 0.15 : 0.1);
    const reach = (eye.y - (walks ? 0 : PIVOT_Y)) / drop;
    return { point: dir.multiplyScalar(reach).add(eye), col: null };
  }

  // ---------------------------------------------------------------- moving the goal

  private set(next: Pose, follow: number) {
    this.goal = this.hold(next);
    this.follow = follow;
    this.refit = null;
  }

  /** The map `p`, slid level until the world point `g` shows at the pixel. */
  private slid(p: Pose, g: Vector3, x: number, y: number): Pose {
    const dir = this.through(p, x, y);
    if (dir.y > -0.1) dir.setY(-0.1);
    const back = heading(p).multiplyScalar(p.dist);
    const s = (PIVOT_Y - back.y - g.y) / -dir.y;
    return { ...p, x: g.x - dir.x * s + back.x, z: g.z - dir.z * s + back.z };
  }

  /** Where a world point shows, for a camera at `p`. */
  private pixelOf(p: Pose, g: Vector3) {
    const m = this.middle();
    const v = g.clone().sub(eyeOf(p));
    const dir = heading(p);
    const right = new Vector3(Math.cos(p.turn), 0, -Math.sin(p.turn));
    const up = new Vector3().crossVectors(right, dir);
    const depth = Math.max(v.dot(dir), 0.1) * this.pixel(p.lens);
    return { x: m.x + v.dot(right) / depth, y: m.y - v.dot(up) / depth };
  }

  /** Zoom by `k` (below 1: in) on what is under the pixel. */
  zoomAt(x: number, y: number, k: number, follow = FOLLOW_ZOOM) {
    this.interrupt();
    const now = performance.now();
    const a = this.anchor;
    if (!a || now - a.t > 250 || Math.abs(x - a.x) + Math.abs(y - a.y) > 3) {
      const { point: g, col } = this.pick(x, y);
      this.anchor = { x, y, t: now, g, col };
    } else a.t = now;
    const { g, col } = this.anchor!;
    if (this.mode === "explore") return this.approach(g, col, k, follow);
    const at = this.pixelOf(this.goal, g);
    const next = this.hold({ ...this.goal, dist: this.goal.dist * k });
    this.set(this.slid({ ...this.goal, dist: next.dist }, g, at.x, at.y), follow);
  }

  /** On a walk a zoom is steps: towards the point and back, with the shelf looked at kept in sight. */
  private approach(g: Vector3, col: C | null, k: number, follow: number) {
    const from = this.goal;
    const [dx, dz] = [g.x - from.x, g.z - from.z];
    const away = Math.hypot(dx, dz);
    if (away < 0.05) return;
    const step = clamp(clamp(away, 1, 7) * (1 - k), -2, Math.max(away - 0.1, 0));
    const at = slide(this.world.ground, from, { x: from.x + (dx / away) * step, z: from.z + (dz / away) * step });
    let { tilt } = from;
    if (col) tilt += Math.atan2(Math.hypot(g.x - at.x, g.z - at.z), EYE - g.y) - Math.atan2(away, EYE - g.y);
    this.set({ ...from, ...at, tilt }, follow);
  }

  /** Walks `right` and `forward` metres, along what is in the way. */
  private stroll(right: number, forward: number, follow: number) {
    const { goal } = this;
    const [sin, cos] = [Math.sin(goal.turn), Math.cos(goal.turn)];
    const to = { x: goal.x + cos * right - sin * forward, z: goal.z - sin * right - cos * forward };
    this.set({ ...goal, ...slide(this.world.ground, goal, to) }, follow);
  }

  /** Moves what is in view by so many pixels. */
  private shift(dx: number, dy: number, follow: number, depth = 3) {
    if (this.mode === "explore") {
      const m = this.pixel(this.goal.lens) * depth;
      // The floor at that depth goes by faster than what stands on it
      return this.stroll(-dx * m, dy * m * clamp(depth / EYE, 1, 2.2), follow);
    }
    const { goal } = this;
    const m = this.pixel(goal.lens) * goal.dist;
    const right = -dx * m;
    const north = (dy * m) / Math.cos(goal.tilt);
    const [sin, cos] = [Math.sin(goal.turn), Math.cos(goal.turn)];
    const x = goal.x + cos * right - sin * north;
    const z = goal.z - sin * right - cos * north;
    this.set({ ...goal, x, z }, follow);
  }

  /** Turns and tilts with the hand: the model about the middle of the view, or on a walk the head. */
  private look(dx: number, dy: number) {
    if (this.mode === "plan") return;
    const { goal } = this;
    if (this.mode === "explore") {
      const a = this.pixel(goal.lens) * 1.5;
      return this.set({ ...goal, turn: goal.turn + dx * a, tilt: goal.tilt + dy * a }, FOLLOW_DRAG);
    }
    const a = ORBIT / this.size.h;
    this.set({ ...goal, turn: goal.turn - dx * a, tilt: this.tilted(-dy * a) }, FOLLOW_DRAG);
  }

  /** The tilt of the model, turned as far as the camera stays above the walls at this distance. */
  private tilted(by: number) {
    const low = Math.acos(clamp((MAP_LOW - PIVOT_Y) / this.goal.dist, 0, 1));
    return Math.min(this.goal.tilt + by, Math.max(low, MAP_TILT[0]));
  }

  // ---------------------------------------------------------------- mouse, trackpad and fingers

  private bindPointer() {
    const { el } = this;
    const { signal } = this.input;
    type Spot = { x: number; y: number };
    /** Pointers on the canvas; `turns` for a drag that turns the view. */
    const pts = new Map<number, Spot & { turns: boolean }>();
    /** Where the pointer went down, or a finger was left over, until it becomes a drag. */
    let press: Spot | null = null;
    let slop = 6;
    /** Moves the view by the pixels one pointer has gone. */
    let drag: ((dx: number, dy: number) => void) | null = null;
    /** Two fingers: where they came down, and what they turned out to be doing. */
    let pair: { from: [Spot, Spot]; move: (() => void) | null } | null = null;
    let trail: (Spot & { t: number })[] = [];
    let tap: (Spot & { t: number }) | null = null;
    let downAt = 0;
    /** Where the mouse last was with Shift held and no button down: from there on it turns the view. */
    let hover: Spot | null = null;

    const tapped = (at: Spot) =>
      this.onTap?.(this.pick(at.x, at.y).col, { x: at.x - this.rect.left, y: at.y - this.rect.top });

    const two = () => {
      const [a, b] = [...pts.values()];
      return [a!, b!] as [Spot, Spot];
    };
    const span = ([a, b]: [Spot, Spot]) => ({
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      d: Math.max(Math.hypot(a.x - b.x, a.y - b.y), PINCH_MIN),
      a: Math.atan2(b.y - a.y, b.x - a.x),
    });

    /** Takes hold of the world where the pointer is now. */
    const grab = (at: Spot & { turns: boolean }) => {
      if (at.turns && this.mode !== "plan") return (dx: number, dy: number) => this.look(dx, dy);
      const { point } = this.pick(at.x, at.y);
      if (this.mode === "explore") {
        const depth = clamp(point.distanceTo(eyeOf(this.pose)), 1.2, 5);
        return (dx: number, dy: number) => this.shift(dx, dy, FOLLOW_DRAG, depth);
      }
      let { x, y } = at;
      return (dx: number, dy: number) => {
        [x, y] = [x + dx, y + dy];
        this.set(this.slid(this.goal, point, x, y), FOLLOW_DRAG);
      };
    };

    /** Two fingers side by side tilt, or on a walk look round. Else they zoom, turn and move at once. */
    const grabPair = (how: "pinch" | "upright" | "level") => {
      let last = span(two());
      if (how !== "pinch" && (this.mode === "explore" || (this.mode === "overview" && how === "upright")))
        return () => {
          const now = span(two());
          this.look(this.mode === "explore" ? now.x - last.x : 0, now.y - last.y);
          last = now;
        };
      const { point, col } = this.pick(last.x, last.y);
      let twist = 0;
      return () => {
        const now = span(two());
        const k = clamp(last.d / now.d, 0.5, 2);
        const by = nearTurn(0, now.a - last.a);
        last = now;
        const was = Math.max(Math.abs(twist) - TWIST_SLOP, 0) * Math.sign(twist);
        twist += by;
        const turn = Math.max(Math.abs(twist) - TWIST_SLOP, 0) * Math.sign(twist) - was;
        if (this.mode === "explore") {
          this.approach(point, col, k, FOLLOW_DRAG);
          if (turn) this.set({ ...this.goal, turn: this.goal.turn + turn }, FOLLOW_DRAG);
          return;
        }
        const next = { ...this.goal, dist: this.goal.dist * k };
        if (this.mode === "overview") next.turn += turn;
        this.set(this.slid({ ...next, dist: this.hold(next).dist }, point, now.x, now.y), FOLLOW_DRAG);
      };
    };

    /** Starts over with the pointers there are: nothing jumps when a finger joins or leaves. */
    const regrip = () => {
      drag = pair = null;
      trail = [];
      if (pts.size > 1) {
        press = null;
        const [a, b] = two();
        pair = { from: [{ ...a }, { ...b }], move: null };
      } else {
        const [p] = pts.values();
        press = p ? { x: p.x, y: p.y } : null;
      }
    };
    this.regrip = () => void (pts.size && regrip());
    this.letGo = () => {
      pts.clear();
      tap = null;
      regrip();
    };

    el.addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType === "mouse" && pts.size) return; // a second button changes nothing
        el.setPointerCapture(e.pointerId);
        hover = null;
        this.interrupt(true);
        const turns = e.button !== 0 || e.shiftKey || e.altKey || e.ctrlKey;
        pts.set(e.pointerId, { x: e.clientX, y: e.clientY, turns });
        slop = e.pointerType === "mouse" ? 3 : 6;
        if (pts.size > 1) tap = null;
        downAt = pts.size > 1 ? -Infinity : e.timeStamp;
        if (e.pointerType === "touch")
          el.dispatchEvent(new CustomEvent("mapinput", { bubbles: true, detail: "touch" }));
        regrip();
      },
      { signal },
    );

    const turnByHand = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || !e.shiftKey || e.buttons || pts.size || this.mode === "plan") {
        hover = null;
        return;
      }
      if (hover) this.look(e.clientX - hover.x, e.clientY - hover.y);
      else this.interrupt(true);
      hover = { x: e.clientX, y: e.clientY };
    };
    el.addEventListener("pointerleave", () => (hover = null), { signal });

    el.addEventListener(
      "pointermove",
      (e) => {
        const p = pts.get(e.pointerId);
        if (!p) return turnByHand(e);
        // The button came up where the page could not see it (another window took the focus mid-drag)
        if (e.pointerType === "mouse" && !e.buttons) return lift(e);
        const [dx, dy] = [e.clientX - p.x, e.clientY - p.y];
        [p.x, p.y] = [e.clientX, e.clientY];
        if (pair) {
          if (!pair.move) {
            const how = twoFingers(pair.from, two());
            if (how) pair.move = grabPair(how);
          } else pair.move();
          return;
        }
        if (press) {
          if (!dragged(press, p.x, p.y, slop)) return;
          // The trembling is left out, so the picture sets off without a jump
          const [x, y] = [p.x - press.x, p.y - press.y];
          const rest = 1 - slop / Math.hypot(x, y);
          drag = grab({ ...p, ...press });
          press = null;
          drag(x * rest, y * rest);
        } else drag?.(dx, dy);
        trail.push({ x: p.x, y: p.y, t: e.timeStamp });
        while (e.timeStamp - trail[0]!.t > 80) trail.shift();
      },
      { signal },
    );

    const lift = (e: PointerEvent) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      pts.delete(e.pointerId);
      const ended = e.type === "pointerup";
      if (ended && drag && trail.length > 1 && !prefersReducedMotion()) {
        const [a, b] = [trail[0]!, trail.at(-1)!];
        const speed = Math.hypot(b.x - a.x, b.y - a.y) / Math.max(b.t - a.t, 8);
        const share = speed && Math.min(1, 2.5 / speed) / Math.max(b.t - a.t, 8);
        // Held still before letting go: it stays where it was put
        if (speed > 0.1 && e.timeStamp - b.t < 50)
          this.coast = { vx: (b.x - a.x) * share * 1000, vy: (b.y - a.y) * share * 1000, move: drag };
      }
      if (ended && press && e.pointerType === "touch" && e.timeStamp - downAt < 300) {
        if (tap && e.timeStamp - tap.t < 350 && !dragged(tap, p.x, p.y, 32)) {
          tap = null;
          this.zoomAt(p.x, p.y, 0.5, 0.07);
        } else {
          tap = { x: p.x, y: p.y, t: e.timeStamp };
          // Not yet: a second tap makes it a zoom
          this.tapTimer = window.setTimeout(() => tapped(p), 300);
        }
      } else {
        tap = null;
        if (ended && press && e.pointerType !== "touch" && e.button === 0) tapped(p);
      }
      regrip();
    };
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const)
      el.addEventListener(name, lift, { signal });
    addEventListener("blur", () => this.letGo(), { signal });
    // Right drag turns and a long press is a hold: neither opens the browser's menu
    el.addEventListener("contextmenu", (e) => e.preventDefault(), { signal });
    // Nor does the middle button start the browser's own scrolling
    el.addEventListener("mousedown", (e) => e.button === 1 && e.preventDefault(), { signal });

    const memory = wheelMemory();
    el.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        // Read first: Firefox reports a wheel's lines as pixels to a page that reads the deltas before the mode
        const { deltaMode: mode } = e;
        const legacy = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY ?? 0;
        const sample = { dx: e.deltaX, dy: e.deltaY, mode, ctrl: e.ctrlKey, legacy, t: e.timeStamp };
        const input = wheelInput(sample, memory);
        el.dispatchEvent(new CustomEvent("mapinput", { bubbles: true, detail: input }));
        if (pts.size) return; // a drag is under way: it has the view
        if (input === "pan") {
          this.interrupt();
          this.anchor = null;
          this.shift(-e.deltaX, -e.deltaY, FOLLOW_DRAG);
        } else this.zoomAt(e.clientX, e.clientY, wheelFactor(sample), input === "pinch" ? 0.03 : FOLLOW_ZOOM);
      },
      { passive: false, signal },
    );

    // Safari reports a trackpad pinch as a gesture with running totals. Fingers on its screen are pointers too.
    let scale = 1,
      rotation = 0;
    for (const name of ["gesturestart", "gesturechange", "gestureend"])
      el.addEventListener(
        name,
        (event) => {
          event.preventDefault();
          if (pts.size) return;
          const e = event as MouseEvent & { scale: number; rotation: number };
          if (name === "gesturechange") {
            if (e.scale > 0 && scale !== e.scale) this.zoomAt(e.clientX, e.clientY, scale / e.scale, 0.03);
            if (this.mode !== "plan" && rotation !== e.rotation)
              this.set({ ...this.goal, turn: this.goal.turn + (e.rotation - rotation) * RAD }, 0.03);
          }
          scale = e.scale;
          rotation = e.rotation;
        },
        { passive: false, signal },
      );
  }

  // ---------------------------------------------------------------- keys and the frame loop

  /** A navigation key went down or up. False: not one of ours. */
  key(code: string, down: boolean) {
    if (!(code in KEYS)) return false;
    if (!down) this.keys.delete(code);
    else if (!this.keys.has(code)) {
      this.interrupt();
      this.keys.add(code);
    }
    return true;
  }

  releaseKeys() {
    this.keys.clear();
  }

  /** Held keys move the goal every frame: even motion, not the keyboard's repeat rate. */
  private stepKeys(dt: number) {
    let [right, forward, zoom, turn, tilt] = [0, 0, 0, 0, 0];
    for (const code of this.keys) {
      const k = KEYS[code]!;
      right += k[0];
      forward += k[1];
      zoom += k[2];
      turn += k[3];
      tilt += k[4] ?? 0;
    }
    if (zoom) {
      const m = this.middle();
      this.zoomAt(m.x, m.y, Math.exp(-zoom * 1.4 * dt), FOLLOW_KEY);
    }
    const walks = this.mode === "explore";
    if (right || forward) {
      const slant = right && forward ? Math.SQRT1_2 : 1;
      this.anchor = null;
      if (walks) this.stroll(right * slant * WALK_SPEED * dt, forward * slant * WALK_SPEED * dt, FOLLOW_KEY);
      else {
        const px = 0.8 * this.size.h * slant * dt;
        this.shift(-right * px, forward * px, FOLLOW_KEY);
      }
    }
    if ((turn || tilt) && this.mode !== "plan") {
      // On a walk the head turns the way the key points, on the model the camera goes round that way
      const by = (walks ? -1 : 1) * turn * 1.5 * dt;
      const next = walks ? this.goal.tilt + tilt * dt : this.tilted(tilt * dt);
      this.set({ ...this.goal, turn: this.goal.turn + by, tilt: next }, FOLLOW_KEY);
    }
  }

  private stepCoast(dt: number) {
    const { coast } = this;
    if (!coast) return;
    coast.move(coast.vx * dt, coast.vy * dt);
    const slower = Math.exp(-dt / COAST);
    coast.vx *= slower;
    coast.vy *= slower;
    if (Math.hypot(coast.vx, coast.vy) < 12) this.coast = null;
  }

  /** The camera after `dt` more seconds. True while it is on its way. */
  private advance(dt: number) {
    const { flight, goal, mid, pose } = this;
    if (flight) {
      flight.t += dt / flight.seconds;
      if (flight.t >= 1) this.arrive();
      else this.pose = this.airborne(flight, flight.t);
      return true;
    }
    // A tenth of a pixel or so from the goal is there
    const scale = Math.max(pose.dist, 1) / pose.lens;
    const off = (p: Pose) =>
      Math.max(Math.hypot(goal.x - p.x, goal.y - p.y, goal.z - p.z), Math.abs(goal.dist - p.dist)) / scale +
      Math.abs(goal.turn - p.turn) +
      Math.abs(goal.tilt - p.tilt) +
      Math.abs(goal.lens - p.lens);
    if (off(pose) + off(mid) < 3e-4) {
      const last = off(pose) > 0;
      if (last) this.arrive();
      return last;
    }
    const share = prefersReducedMotion() ? 1 : 1 - Math.exp(-dt / this.follow);
    const before = { x: pose.x, z: pose.z };
    for (const k of AXES) {
      mid[k] = lerp(mid[k], goal[k], share);
      pose[k] = lerp(pose[k], mid[k], share);
    }
    if (this.mode === "explore") {
      // The straight line to the goal may cut a corner that the goal itself went round
      const at = slide(this.world.ground, before, pose);
      [pose.x, pose.z] = [at.x, at.z];
      const left = (p: { x: number; z: number }) => Math.hypot(goal.x - p.x, goal.z - p.z);
      // Held up by something, and no closer than before: this is where it ends
      if (Math.hypot(at.x - before.x, at.z - before.z) < 1e-3 && left(at) > 1e-4 && left(at) >= left(before))
        [goal.x, goal.z, mid.x, mid.z] = [at.x, at.z, at.x, at.z];
    }
    return true;
  }

  /** The sheet moved: the middle of the view follows it. */
  private easeOffset(dt: number) {
    const { offset, insets } = this;
    const [dr, db] = [insets.right - offset.right, insets.bottom - offset.bottom];
    if (!dr && !db) return false;
    const share = Math.abs(dr) + Math.abs(db) < 0.5 ? 1 : 1 - Math.exp(-dt / 0.08);
    offset.right += dr * share;
    offset.bottom += db * share;
    this.project();
    return true;
  }

  /** Once a frame. True when the camera moved. */
  update(dt: number) {
    this.started = true;
    dt = Math.min(dt, 0.1); // after a hitch the motion carries on; it does not leap to its end
    if (this.keys.size) this.stepKeys(dt);
    this.stepCoast(dt);
    const slid = this.easeOffset(dt);
    const moved = this.advance(dt) || slid || this.placed;
    this.placed = false;
    if (moved) {
      this.place();
      this.onChange();
    } else if (this.moving) this.locate();
    this.moving = moved;
    return moved;
  }

  private place() {
    const { camera, pose } = this;
    camera.position.copy(eyeOf(pose));
    camera.rotation.set(pose.tilt - Math.PI / 2, pose.turn, 0);
    // The near plane just short of the building keeps depth precise from as high up as the plan is seen
    const away = this.shell.distanceToPoint(camera.position);
    const near = Math.max(0.05, away / 2);
    if (near !== camera.near || pose.lens !== camera.zoom) {
      camera.near = near;
      camera.far = Math.max(400, away + 100);
      camera.zoom = pose.lens;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
  }

  dispose() {
    clearTimeout(this.tapTimer);
    this.input.abort();
  }
}

// ---------------------------------------------------------------- what stands on the floor

/** The shapes of the room as one walks round them, cut to the furniture itself. `blocks`: boxes for all the rest. */
export function roomSolids(columns: Iterable<Column>, blocks: { c: Vector3; hx: number; hz: number }[]): Solid[] {
  const box = (x: number, z: number, yaw: number, w: number, d: number, tall: boolean, round = 0): Solid => ({
    x,
    z,
    cos: Math.cos(yaw),
    sin: Math.sin(yaw),
    hw: w / 2,
    hd: d / 2,
    round,
    tall,
  });
  const ring = (x: number, z: number, mid: number, half: number, from: number, to: number): Solid => ({
    x,
    z,
    cos: Math.cos(mid),
    sin: Math.sin(mid),
    hw: 0,
    hd: (to - from) / 2,
    arc: { r: (from + to) / 2, half },
    tall: true,
  });
  const solids: Solid[] = [];
  // The round cases stand in half rings, closed at the ends and in the middle
  for (const { x, z } of islands)
    for (const side of [-1, 1])
      solids.push(ring(x, z, (side * Math.PI) / 2, SWEEP + 0.02, RADIUS - DEPTH - 0.03, RADIUS + DEPTH + 0.03));
  for (const c of columns)
    if (!c.arc) solids.push(box(c.center.x, c.center.z, c.angle, c.width + 2 * endPanel, c.depth + 0.02, true));
  for (const { x, z } of islands) solids.push(box(x, z, 0, 1.76, 1.76, false, 0.88));
  for (const { x, z, w, d, oval } of study) solids.push(box(x, z, 0, w, d, false, oval ? d / 2 : 0.03));
  for (const { x, z, yaw, w, d } of carrels) solids.push(box(x, z, yaw, w, d, true));
  // A chair's back leans out behind the seat
  for (const { x, z, yaw, rolling } of chairs)
    solids.push(box(x + 0.04 * Math.sin(yaw), z + 0.04 * Math.cos(yaw), yaw, 0.5, 0.54, false, rolling ? 0.25 : 0.08));
  // The desk: a half round counter to sit at, and the bowed front before it
  solids.push(
    ring(reception.x, reception.z, Math.PI / 2, Math.PI / 2 - 0.12, 0.46, 1.24),
    ring(reception.x, reception.z + 1.45, -Math.PI / 2, 0.85, 1.77, 1.96),
  );
  // The model's own boxes are wider than these: they hold the chairs as well
  const drawn = [
    ...islands.flatMap(({ x, z }) => [-1, 1].map((side) => ({ x, z: z + side * RADIUS }))),
    ...study,
    { x: reception.x, z: reception.z + 0.39 },
    ...carrels.map(({ x, z, yaw }) => ({ x: x + 0.21 * Math.sin(yaw), z: z + 0.21 * Math.cos(yaw) })),
  ];
  for (const { c, hx, hz } of blocks) {
    if (drawn.some((p) => Math.hypot(p.x - c.x, p.z - c.z) < 0.02)) continue;
    // The bins and the carton by the door, and the copier. Walls are thinner, piers thicker
    const thin = Math.min(hx, hz);
    const low = Math.hypot(c.x - copier.x, c.z - copier.z) < 0.02 || (thin > 0.2 && thin < 0.25);
    solids.push(box(c.x, c.z, 0, 2 * hx, 2 * hz, !low));
  }
  return solids;
}
