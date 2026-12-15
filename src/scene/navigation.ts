// Getting around the library.
//
// Three views, one button that goes round them (on the canvas, or O). Esc leads back to the overview:
//
//   Overview  The whole floor as a tilted map with north fixed, fitted to the part of the canvas the
//             search panel leaves free. Drag pans, wheel or pinch zooms, a tap shows shelves. Zooming in far enough walks in too.
//   Explore   Among the shelves. Drag orbits about what is in the middle of the view, right drag or
//             two fingers or Shift/Alt drag pan, wheel or pinch zooms. Searching for a book lands here, facing its shelf.
//   Plan      The floor plan: straight down, north up, through a lens so long that it reads as flat.
//             Moves like the overview, never tilts or turns.
//
// Rules every view keeps:
//   - Zoom and pan hold on to the point under the pointer (or between two fingers): it stays there
//     while the camera moves. A double click zooms to a case.
//   - The orbit point is put back on what the view centre hits at the start of every orbit, and rests
//     at shelf height otherwise. It never goes under the floor or out of the building, so neither
//     does the camera, but for a case seen whole from outside the aisle.
//   - Zooming steers the view: level with the books and square to their case up close (tiltBand,
//     yawStep), looking down on the room from afar.
//   - A camera that would pass through a bookcase, a table or a partition glides over it instead
//     (liftOver). A case is seen whole through a natural lens: where a desk or a narrow aisle leaves no
//     room for that, the camera stands behind what is in the way, and that is cut away (clearAhead, cutWeight).
//   - Limits clamp: the last step always lands on the limit, then further input does nothing.
//   - A gesture takes over from a flight in progress from where the picture is, without a jump:
//     a grab stops it dead, a zoom or a key lets it coast to a halt.
//
// Keys (when not typing): arrows or WASD pan, + and - zoom, Q and E turn, O next view, Esc back.

import CameraControls from "camera-controls";
import { Box3, type InstancedMesh, type PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from "three";
import { inside } from "./model/room";
import {
  BASE_FOV,
  FACING,
  FLOOR_Y,
  MIN_RADIUS,
  PIVOT_Y,
  PLAN_FOV,
  clamp,
  clearAhead,
  columnDistance,
  cutWeight,
  dragged,
  columnGesture,
  type Press,
  exitDistance,
  exploreFov,
  fitDistance,
  halfTan,
  lensZoom,
  liftOver,
  pivotDistance,
  smoothstep,
  tiltStep,
  wheelFactor,
  wheelInput,
  yawStep,
  zoomDistance,
  type NavMode,
  type Solid,
} from "./nav-math";

/** What navigation needs to know about a bookcase. */
export interface NavCase {
  center: Vector3;
  width: number;
  depth: number;
  angle: number;
  height: number;
  front: Vector3;
}

interface World<C> {
  floor: Box3;
  outline: readonly (readonly [number, number])[];
  /** one box per case, in the order of `cases` */
  hitMesh: InstancedMesh;
  cases: C[];
  /** tables, counters, partitions: what else the camera keeps clear of */
  furniture: Solid[];
}

const UP = new Vector3(0, 1, 0);
const SHELF_PLANE = new Plane(UP, -PIVOT_Y);
const NEAR = 0.55; // closest the camera comes to what it zooms on
const OVERVIEW_NEAR = 7; // zooming closer than this in the overview walks in among the shelves
const PLAN_NEAR = 24; // closest the plan's long lens comes: about two cases across
const MAX_POLAR = (88 * Math.PI) / 180;
const ZOOM_SMOOTH = 0.18;
const DRAG_SMOOTH = 0.06;
const KEY_SMOOTH = 0.14;
const PINCH_MIN = 24; // fingers closer than this (crossing) do not zoom: the ratio explodes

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

export class Navigation<C extends NavCase> {
  mode: NavMode = "overview";
  onMode: ((mode: NavMode) => void) | null = null;
  /** The case the view rests by while exploring (null: on the map, or out in the open). */
  onWhere: ((col: C | null) => void) | null = null;
  onTap: ((col: C | null, zoom?: boolean) => void) | null = null;
  onHover: ((col: C | null) => void) | null = null;

  private controls: CameraControls;
  private where: C | null = null;
  private moving = false;
  private ray = new Raycaster();
  private bounds: Box3;
  private solids: Solid[];
  private size = { w: 1, h: 1 };
  /** Where the canvas is on the page, read when it is resized: never in the middle of a gesture. */
  private rect = { left: 0, top: 0, width: 1, height: 1 };
  private insets = { right: 0, bottom: 0 };
  /** Furthest the camera backs away from what it zooms on: a little past the overview, and past the plan. */
  private far = 100;
  private planFar = 300;
  /** The camera zoom the view has, or is on its way to. */
  private lens = 1;
  /** The case seen whole: from `eye`, past whatever stands further than `room` from its centre. */
  private cut: { col: C; eye: Vector3; room: number } | null = null;
  /** How far the cut is open (0 to 1), and how deep it goes. Both ease, so shelves never blink in or out. */
  private cutOpen = 0;
  private cutDepth = 0;
  /** The building with its labels: the camera's near plane stays short of it. */
  private hull: Box3;
  private flyToken = 0;
  private flying = false;
  /** Keep a fitted view framed across rotation and sheet changes until the reader takes control. */
  private refit: (() => void) | null = null;
  private started = false;
  /** Height the camera is held above, where it stands inside a case's footprint. */
  private lift = 0;
  private keys = new Set<string>();
  /** The point a burst of zoom steps holds on to: the picture lags the wheel, the point must not change. */
  private anchor: { x: number; y: number; t: number; g: Vector3; col: C | null } | null = null;
  private v1 = new Vector3();
  private v2 = new Vector3();
  private v3 = new Vector3();
  private v4 = new Vector3();
  private v5 = new Vector3();

  constructor(
    private camera: PerspectiveCamera,
    private el: HTMLElement,
    private world: World<C>,
    onChange: () => void,
  ) {
    const c = (this.controls = new CameraControls(camera, el));
    // Only orbiting is left to the controls. Zoom and pan are done here (bindPointer), where they can hold
    // on to the point under the pointer.
    const { NONE } = CameraControls.ACTION;
    c.mouseButtons.left = c.mouseButtons.right = c.mouseButtons.middle = c.mouseButtons.wheel = NONE;
    c.touches.one = c.touches.two = c.touches.three = NONE;
    c.minDistance = MIN_RADIUS;
    c.minPolarAngle = 0.05;
    c.maxPolarAngle = MAX_POLAR;
    c.addEventListener("update", onChange);
    c.addEventListener("rest", () => {
      this.flying = false;
      this.locate();
    });

    this.bounds = world.floor.clone().expandByScalar(1.5);
    this.bounds.min.y = FLOOR_Y;
    this.bounds.max.y = 3;
    c.setBoundary(this.bounds);
    this.hull = this.bounds.clone();
    this.hull.max.y = 8;
    this.solids = world.cases.map((col) => ({
      x: col.center.x,
      z: col.center.z,
      cos: Math.cos(col.angle),
      sin: Math.sin(col.angle),
      hw: col.width / 2,
      hd: col.depth / 2,
      top: col.height + 0.3,
    }));
    this.solids.push(...world.furniture);
    this.bindPointer();
  }

  // ---------------------------------------------------------------- modes and flights

  /** The whole library, long side along the long side of the free canvas. */
  overview(animate = true) {
    this.setMode("overview");
    const { floor } = this.world;
    // Keep the model clear of the controls below, and as far from the top.
    const { x: tanX, y } = this.viewTan(BASE_FOV);
    const height = this.size.h - this.insets.bottom;
    const tanY = y * Math.max(0.45, 1 - 104 / height);
    const aspect = tanX / tanY;
    const back = (
      aspect > 1.55 ? new Vector3(1, 1.55, 0.16) : new Vector3(0.15, clamp(0.82 / aspect, 0.47, 1.65), 1)
    ).normalize();
    const right = new Vector3().crossVectors(UP, back).normalize();
    const up = new Vector3().crossVectors(back, right);
    const target = floor.getCenter(new Vector3()).setY(PIVOT_Y);
    const corners = [-0.32, 3.1].flatMap((h) =>
      this.world.outline.map(([x, z]) => {
        const p = this.v2.set(x, h, z).sub(target);
        return { x: p.dot(right), y: p.dot(up), z: p.dot(back) };
      }),
    );
    // Centre the projected outline, including its recesses and nearer, larger end.
    const shift = (axis: "x" | "y", tan: number) => {
      const extent = (sign: number) => Math.max(...corners.map((p) => sign * p[axis] + tan * p.z));
      return (extent(1) - extent(-1)) / 2;
    };
    const dx = shift("x", tanX),
      dy = shift("y", tanY);
    target.addScaledVector(right, dx).addScaledVector(up, dy);
    const along = (PIVOT_Y - target.y) / back.y;
    target.addScaledVector(back, along);
    const dist = fitDistance(
      corners.map((p) => ({ x: p.x - dx, y: p.y - dy, z: p.z - along })),
      tanX * 0.95,
      tanY * 0.96,
    );
    this.far = dist * 1.05;
    this.fly(target.clone().addScaledVector(back, dist), target, false, animate, 1);
    this.refit = () => this.overview(this.started);
  }

  /** The floor plan, all of it, in the free part of the canvas. */
  plan(animate = true) {
    this.setMode("plan");
    const { x: tanX, y } = this.viewTan(PLAN_FOV);
    const tanY = y * Math.max(0.45, 1 - 104 / (this.size.h - this.insets.bottom));
    const target = this.world.floor.getCenter(new Vector3()).setY(PIVOT_Y);
    const points = this.world.outline.map(([x, z]) => ({ x: x - target.x, y: z - target.z, z: 2 }));
    const dist = fitDistance(points, tanX * 0.94, tanY * 0.96);
    this.planFar = dist * 1.05;
    this.fly(this.above(target, dist), target, false, animate, lensZoom(PLAN_FOV));
    this.refit = () => this.plan(this.started);
  }

  /** Straight above a point, a hair to the south of it: that is what keeps north up. */
  private above(target: Vector3, dist: number) {
    return target.clone().add(new Vector3(0, dist, dist * 1e-4));
  }

  /** From the overview or the plan down among the shelves, around the middle of what is in view. */
  explore() {
    if (this.mode === "explore") return;
    const c = this.controls;
    const target = c.getTarget(new Vector3(), true);
    // As much of the floor as the view shows now, but near enough to stand inside the walls
    const lens = this.exploreLens();
    const r = Math.min((c.getPosition(this.v1, true).distanceTo(target) * lens) / this.lens, 11);
    this.setMode("explore");
    const polar = 1.05;
    const azimuth = c.azimuthAngle + 0.45; // turned a little: the shelves read as 3D
    const pos = new Vector3(Math.sin(azimuth) * Math.sin(polar), Math.cos(polar), Math.cos(azimuth) * Math.sin(polar));
    this.fly(pos.multiplyScalar(r).add(target), target, false, true, lens);
  }

  private exploreLens() {
    return lensZoom(exploreFov(this.size.w / this.size.h));
  }

  /**
   * All of a case, straight on, for comparing its rows with the docked shelf list. What stands between it
   * and a camera that far back is cut away (see `see`).
   */
  inspectCase(col: C, animate = false, dock = { right: 0, bottom: 0 }, swoop = animate) {
    this.setMode("explore");
    const { x: tanX, y: tanY } = this.viewTan(exploreFov(this.size.w / this.size.h));
    const freeWidth = Math.max(80, this.size.w - this.insets.right);
    const freeHeight = Math.max(80, this.size.h - this.insets.bottom);
    const need = columnDistance(
      col.width,
      col.height,
      (tanX * Math.max(80, freeWidth - dock.right)) / freeWidth,
      (tanY * Math.max(80, freeHeight - dock.bottom)) / freeHeight,
    );
    const dist = need + col.depth / 2;
    // Aim beside the case, so that it stands in the middle of what the list leaves free
    const aside = (need * tanX * dock.right) / freeWidth;
    const target = col.center
      .clone()
      .setY(Math.max(FLOOR_Y, col.height / 2 - (need * tanY * dock.bottom) / freeHeight));
    target.x += col.front.z * aside;
    target.z -= col.front.x * aside;
    const eye = target.clone().addScaledVector(col.front, dist);
    this.fly(eye, target, swoop, animate, this.exploreLens());
    const others = this.solids.filter((_, i) => this.world.cases[i] !== col);
    this.cut = { col, eye, room: clearAhead(col, dist, others, inside) };
    this.refit = () => this.inspectCase(col, this.flying, dock, false);
  }

  /** Several cases at once, from the side their books face. */
  frameGroup(cols: C[], animate = true, swoop = animate) {
    this.setMode("explore");
    const box = new Box3();
    for (const col of cols) {
      box.expandByPoint(col.center.clone().setY(col.height));
      box.expandByPoint(col.center.clone().setY(0));
    }
    const c = box.getCenter(new Vector3());
    const r = Math.max(2.5, box.getSize(new Vector3()).length() / 2);
    const avgFront = cols.reduce((a, col) => a.add(col.front), new Vector3()).normalize();
    // Low enough to look into the shelves rather than onto the counter tops
    const dir = avgFront.lengthSq() > 0.1 ? avgFront.setY(0.7).normalize() : new Vector3(0.3, 1, 0.6).normalize();
    // Fit the group into the free canvas, in whichever direction is narrower (portrait phones)
    const { x: tanX, y: tanY } = this.viewTan(exploreFov(this.size.w / this.size.h));
    const dist = (r / Math.sin(Math.atan(Math.min(tanX, tanY)))) * 0.9;
    this.fly(
      c.clone().addScaledVector(dir, dist),
      c.setY(Math.max(c.y * 0.5, FLOOR_Y)),
      swoop,
      animate,
      this.exploreLens(),
    );
    this.refit = () => this.frameGroup(cols, this.flying, false);
  }

  /** One step in (k below 1) or out, on the middle of the free canvas. */
  zoomBy(k: number) {
    const m = this.middle();
    this.zoomAt(m.x, m.y, k, 0.3);
  }

  private setMode(mode: NavMode) {
    const { ROTATE, TOUCH_ROTATE, NONE } = CameraControls.ACTION;
    this.controls.mouseButtons.left = mode === "explore" ? ROTATE : NONE;
    this.controls.touches.one = mode === "explore" ? TOUCH_ROTATE : NONE;
    this.refit = null;
    if (mode === this.mode) return;
    this.mode = mode;
    this.onMode?.(mode);
    if (mode !== "explore") this.locate();
  }

  /** Names the case nearest the point the view turns about, once the camera settles. */
  private locate() {
    let near: C | null = null;
    if (this.mode === "explore") {
      // An inspected case, as long as it is the one in front of the camera; the view may aim beside it
      const { cut, controls } = this;
      const t =
        cut && controls.getPosition(this.v1, false).distanceTo(cut.eye) < 0.3
          ? cut.col.center
          : controls.getTarget(new Vector3(), false);
      let best = 3.5 ** 2;
      for (const c of this.world.cases) {
        const d = (c.center.x - t.x) ** 2 + (c.center.z - t.z) ** 2;
        if (d < best) [best, near] = [d, c];
      }
    }
    if (near === this.where) return;
    this.where = near;
    this.onWhere?.(near);
  }

  /** A programmed move. `swoop` lifts up and over the shelves, then dives in, rather than sliding through them. */
  private fly(pos: Vector3, target: Vector3, swoop: boolean, animate: boolean, lens: number) {
    const token = ++this.flyToken;
    const c = this.controls;
    this.anchor = this.cut = null;
    this.lens = lens;
    const set = (p: Vector3, t: Vector3, smooth: boolean) => {
      void c.setLookAt(p.x, p.y, p.z, t.x, t.y, t.z, smooth);
      void c.zoomTo(lens, smooth);
      c.normalizeRotations(); // turn the short way round
    };
    this.flying = animate && !prefersReducedMotion();
    if (!this.flying) return set(pos, target, false);
    // From high above the plan there is nothing to lift over: it is a dive already
    if (!swoop || this.camera.zoom > 1.5) {
      c.smoothTime = 0.5;
      return set(pos, target, true);
    }
    const from = c.getPosition(new Vector3(), false);
    const lift = Math.min(7, from.distanceTo(pos) * 0.22);
    const mid = from
      .clone()
      .lerp(pos, 0.55)
      .setY(Math.max(from.y, pos.y) + lift);
    const midTarget = c.getTarget(new Vector3(), false).lerp(target, 0.7);
    c.smoothTime = 0.26;
    set(mid, midTarget, true);
    setTimeout(() => {
      if (token !== this.flyToken) return;
      this.flying = true; // a slow first leg may have come to rest
      c.smoothTime = 0.42;
      set(pos, target, true);
    }, 240);
  }

  /**
   * A gesture takes over: whatever is in motion ends where the picture is now. A grab (`dead`) stops it
   * dead, anything else lets a flight coast to a halt. The lens goes on to the one of the view, from as
   * much nearer or further as keeps the picture the same size. The plan still ends up flat.
   */
  private interrupt(dead = false) {
    if (!dead || this.flying) this.refit = null; // a press on a view at rest has changed nothing yet
    this.flyToken++;
    this.onHover?.(null);
    if (!dead) this.onTap?.(null); // what a tap showed is about a view that is going away
    if (this.flying || dead) {
      const c = this.controls;
      const p = c.getPosition(this.v1, false);
      const t = c.getTarget(this.v2, false);
      p.sub(t).multiplyScalar(this.lens / this.camera.zoom);
      if (this.mode === "plan") p.copy(this.above(t, p.length()));
      else p.add(t);
      const smooth = !dead || (this.mode === "plan" && this.flying);
      c.smoothTime = 0.2;
      void c.setLookAt(p.x, p.y, p.z, t.x, t.y, t.z, smooth);
      void c.zoomTo(this.lens, smooth);
      c.normalizeRotations();
    }
    this.flying = false;
  }

  // ---------------------------------------------------------------- view

  setViewport(w: number, h: number) {
    this.size = { w, h };
    this.rect = this.el.getBoundingClientRect();
    this.updateProjection();
  }

  /** Room the panel or bottom sheet takes over the canvas, so the view centres in what is left. */
  setInsets(right: number, bottom: number) {
    if (right === this.insets.right && bottom === this.insets.bottom) return;
    this.insets = { right, bottom };
    this.updateProjection();
  }

  private updateProjection() {
    const { w, h } = this.size;
    const { right, bottom } = this.insets;
    // A virtual frame wider/taller than the canvas, cropped so its centre is the free area's centre.
    const fw = w + right;
    const fh = h + bottom;
    this.camera.fov = (2 * Math.atan(halfTan(BASE_FOV) * (fh / h)) * 180) / Math.PI;
    this.camera.aspect = fw / fh;
    if (right || bottom) this.camera.setViewOffset(fw, fh, right, bottom, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    this.refit?.();
  }

  /** Half-view tangents of the free part of the canvas, through a lens of `fov` degrees. */
  private viewTan(fov: number) {
    const tan = halfTan(fov) / this.size.h;
    return {
      x: tan * Math.max(this.size.w - this.insets.right, 80),
      y: tan * Math.max(this.size.h - this.insets.bottom, 80),
    };
  }

  /** Middle of the free part of the canvas, in client coordinates. */
  private middle() {
    const r = this.rect;
    return { x: r.left + (r.width - this.insets.right) / 2, y: r.top + (r.height - this.insets.bottom) / 2 };
  }

  private ndc(x: number, y: number) {
    const r = this.rect;
    return new Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
  }

  /** What is under a pixel: a point on a case, else at shelf height, else out along the ray. */
  private pick(x: number, y: number): { point: Vector3; col: C | null } {
    this.ray.setFromCamera(this.ndc(x, y), this.camera);
    // Only what is drawn can be hit: not the shelves cut away in front of an inspected case
    this.ray.near = this.camera.near / this.ray.ray.direction.dot(this.camera.getWorldDirection(this.v1));
    const hit = this.ray.intersectObject(this.world.hitMesh)[0];
    if (hit) return { point: hit.point, col: this.world.cases[hit.instanceId!] ?? null };
    const eye = this.camera.position;
    const reach = Math.max(12, eye.y * 4);
    const p = this.ray.ray.intersectPlane(SHELF_PLANE, new Vector3());
    if (p && p.distanceTo(eye) < reach) return { point: p, col: null };
    return { point: this.ray.ray.at(Math.min(reach, this.controls.distance), new Vector3()), col: null };
  }

  // ---------------------------------------------------------------- zoom and pan

  /** Zoom by `k` (below 1: in) on what is under the pixel. */
  zoomAt(x: number, y: number, k: number, smoothTime = ZOOM_SMOOTH) {
    this.interrupt();
    const now = performance.now();
    const a = this.anchor;
    if (!a || now - a.t > 220 || Math.abs(x - a.x) + Math.abs(y - a.y) > 3) {
      const hit = this.aim(this.pick(x, y));
      this.anchor = { x, y, t: now, g: hit.point, col: hit.col };
    } else a.t = now;
    this.glide(this.anchor!.g, x, y, k, smoothTime, this.anchor!.col);
  }

  /**
   * Where a zoom at a case should end: in front of books. From afar it aims for shelves at eye height
   * rather than the top or the back it happened to hit: those of the nearest case there that faces the
   * view (its back-to-back neighbour, if need be), else round at the front of the case itself. Up close,
   * where that would tug the picture sideways, the point is taken as it is. `col` is the case to turn to.
   */
  private aim(hit: { point: Vector3; col: C | null }) {
    const { point } = hit;
    if (!hit.col || this.mode === "plan") return { point, col: null };
    const far = smoothstep(5, 10, this.camera.position.distanceTo(point));
    const heading = this.camera.getWorldDirection(this.v1).setY(0).normalize();
    let col: C | null = null;
    let best = Infinity;
    for (const c of this.world.cases) {
      const d = Math.hypot(c.center.x - point.x, c.center.z - point.z);
      if (d < best && d < c.width / 2 + 1.2 && heading.dot(c.front) < -Math.cos(FACING)) [col, best] = [c, d];
    }
    if (!col && far === 1) col = hit.col;
    if (!col || !far) return { point, col: col === hit.col ? col : null };
    const off = this.v2.subVectors(point, col.center);
    const side = this.v3.set(col.front.z, 0, -col.front.x);
    const along = clamp(off.dot(side), 0.1 - col.width / 2, col.width / 2 - 0.1);
    const shelves = this.v1
      .copy(col.center)
      .addScaledVector(side, along)
      .addScaledVector(col.front, col.depth / 2)
      .setY(clamp(off.y, 0.3, Math.min(col.height - 0.3, 1.5)));
    return { point: point.lerp(shelves, far), col };
  }

  /**
   * Move the camera so the world point `g` shows at the pixel, `k` times as far away as it is now.
   * The view direction stays, so this is a pan, a zoom, or both at once. A zoom in explore mode steers
   * it: tilted for the distance, and turned to face the shelves of the case `col` it is closing in on.
   */
  private glide(g: Vector3, x: number, y: number, k: number, smoothTime: number, col: C | null = null) {
    const c = this.controls;
    const pos = c.getPosition(this.v1, true);
    const dir = c.getTarget(this.v2, true).sub(pos);
    const radius = dir.length();
    dir.divideScalar(radius);
    const d = Math.max(pos.distanceTo(g), 1e-3);
    let s = this.mode === "plan" ? zoomDistance(d, k, PLAN_NEAR, this.planFar) : zoomDistance(d, k, NEAR, this.far);
    if (this.mode === "overview" && s < Math.min(d, OVERVIEW_NEAR)) this.setMode("explore");
    if (this.mode === "explore" && s !== d) {
      const polar = Math.acos(clamp(-dir.y, -1, 1));
      const tilted = clamp(polar + tiltStep(polar, s, s / d), c.minPolarAngle, c.maxPolarAngle);
      let heading = Math.atan2(dir.x, dir.z);
      if (col) heading += yawStep(heading, Math.atan2(-col.front.x, -col.front.z), s, s / d);
      dir.set(Math.sin(heading) * Math.sin(tilted), -Math.cos(tilted), Math.cos(heading) * Math.sin(tilted));
    }
    // The pixel's ray in the view as it will be, its lens included
    const right = this.v3.crossVectors(dir, UP).normalize();
    const up = this.v4.crossVectors(right, dir);
    const n = this.ndc(x, y);
    const px = this.v5.set(n.x, n.y, 0.5).applyMatrix4(this.camera.projectionMatrixInverse);
    const wider = this.camera.zoom / this.lens;
    const u = right
      .multiplyScalar(px.x * wider)
      .addScaledVector(up, px.y * wider)
      .addScaledVector(dir, -px.z)
      .normalize();
    // A plain pan keeps the camera's height, like sliding a map, where the ray meets the point's level cleanly
    if (k === 1 && Math.abs(u.y) > 0.05) {
      const level = (pos.y - g.y) / -u.y;
      if (level > d / 3 && level < d * 3) s = level;
    }
    pos.copy(g).addScaledVector(u, -s);
    pos.y = Math.max(pos.y, FLOOR_Y + 0.2);
    // The orbit point stops at the wall the view runs into, so the camera can still come up to that wall
    const wall = exitDistance(pos.x, pos.z, dir.x, dir.z, this.bounds);
    const r = Math.max(
      Math.min(pivotDistance(pos.y, dir.y, (radius * s) / d, Math.max(12, pos.y * 4)), wall),
      MIN_RADIUS,
    );
    // Out of the building: slide the camera back with its orbit point rather than turn it
    const target = this.v4.copy(pos).addScaledVector(dir, r);
    const held = this.bounds.clampPoint(target, this.v3);
    pos.add(held).sub(target);
    c.smoothTime = smoothTime;
    void c.setLookAt(pos.x, pos.y, pos.z, held.x, held.y, held.z, true);
    c.normalizeRotations();
    this.refit = null;
  }

  /** Put the orbit point on what the middle of the view shows, without moving the picture. */
  private repivot() {
    const c = this.controls;
    const pos = c.getPosition(this.v1, false);
    const target = c.getTarget(this.v2, false);
    const radius = pos.distanceTo(target);
    const dir = target.sub(pos).divideScalar(radius);
    const reach = Math.max(10, pos.y * 3);
    this.ray.set(pos, dir);
    this.ray.near = this.camera.near;
    const hit = this.ray.intersectObject(this.world.hitMesh)[0];
    const r =
      hit && hit.distance < reach ? Math.max(hit.distance, MIN_RADIUS) : pivotDistance(pos.y, dir.y, radius, reach);
    const pivot = dir.multiplyScalar(r).add(pos);
    if (this.bounds.containsPoint(pivot)) void c.setLookAt(pos.x, pos.y, pos.z, pivot.x, pivot.y, pivot.z, false);
    this.stepIn();
  }

  /** Turning round a case seen from behind the next one: come into the aisle first, where it stays in sight. */
  private stepIn() {
    if (!this.cut) return;
    const { col, room } = this.cut;
    const c = this.controls;
    const out = (p: Vector3) => p.sub(col.center).dot(col.front);
    if (out(c.getPosition(this.v1, true)) < room + 0.01) return;
    c.smoothTime = 0.15;
    void c.dollyTo(room - 0.15 - out(c.getTarget(this.v1, true)), true); // held at MIN_RADIUS by the controls
  }

  private bindPointer() {
    const el = this.el;
    /** Pointers on the canvas; `button` is the mouse button that went down (0 for fingers). */
    const pts = new Map<number, { x: number; y: number; button: number }>();
    /** The world point held under the pointer, or between two fingers, and the case a pinch closes in on. */
    let grab: { point: Vector3; col: C | null } | null = null;
    let spread = 0;
    let tap: Press | null = null;
    let previous: { col: C; press: Press } | null = null;

    const pans = () => {
      const [first] = pts.values();
      return !!first && (pts.size > 1 || this.mode !== "explore" || first.button !== 0);
    };
    const hold = () => {
      const [a, b] = [...pts.values()];
      if (!a) return null;
      return b
        ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }
        : { x: a.x, y: a.y, d: 0 };
    };
    /** Take hold of the world again whenever the fingers on it change, so nothing jumps. */
    const regrab = () => {
      const h = hold();
      grab = !h || !pans() ? null : h.d ? this.aim(this.pick(h.x, h.y)) : this.pick(h.x, h.y);
      spread = h?.d ? Math.max(h.d, PINCH_MIN) : 0;
    };

    // Set the binding before camera-controls reads it, and keep it for the entire drag.
    el.addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType === "mouse")
          this.controls.mouseButtons.left =
            this.mode === "explore" && !e.shiftKey && !e.altKey
              ? CameraControls.ACTION.ROTATE
              : CameraControls.ACTION.NONE;
      },
      true,
    );
    el.addEventListener("pointerdown", (e) => {
      el.setPointerCapture(e.pointerId);
      this.interrupt(true);
      pts.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY,
        button: e.pointerType === "mouse" ? (e.shiftKey || e.altKey ? 2 : e.button) : 0,
      });
      // Only the main button taps: a right or middle click is a pan that went nowhere
      tap =
        pts.size === 1 && e.button === 0 && !e.shiftKey && !e.altKey
          ? { x: e.clientX, y: e.clientY, t: performance.now() }
          : null;
      if (!tap) this.onTap?.(null);
      regrab();
    });
    const lift = (e: PointerEvent) => {
      if (!pts.delete(e.pointerId)) return;
      regrab();
      const start = tap;
      tap = null;
      const last = previous;
      previous = null;
      if (!start || pts.size || e.type !== "pointerup") return;
      const press = { x: e.clientX, y: e.clientY, t: performance.now() };
      const { col } = this.pick(press.x, press.y);
      const mouse = e.pointerType === "mouse";
      const action = columnGesture(start, press, last && last.col === col ? last.press : null, mouse);
      if (action === "ignore") return;
      if (mouse && col && action === "select") previous = { col, press };
      this.onTap?.(col, action === "zoom");
    };
    el.addEventListener("pointermove", (e) => {
      const p = pts.get(e.pointerId);
      if (!p) {
        if (e.pointerType === "mouse" && !e.buttons && !pts.size && !this.flying)
          this.onHover?.(this.pick(e.clientX, e.clientY).col);
        return;
      }
      // The button came up where the page could not see it (another window took the focus mid-drag)
      if (e.pointerType === "mouse" && !e.buttons) return lift(e);
      p.x = e.clientX;
      p.y = e.clientY;
      if (tap) {
        // camera-controls listens on document. Keep finger jitter out of its orbit gesture.
        if (!dragged(tap, p.x, p.y)) return e.stopPropagation();
        if (!pans()) this.repivot();
        tap = null;
        this.refit = null;
        this.onTap?.(null);
      }
      const h = hold();
      if (!h || !grab || !pans()) return;
      let k = 1;
      if (spread && h.d > PINCH_MIN) {
        k = clamp(spread / h.d, 0.5, 2);
        spread = h.d;
      }
      this.glide(grab.point, h.x, h.y, k, DRAG_SMOOTH, h.d ? grab.col : null);
    });
    el.addEventListener("pointerleave", () => this.onHover?.(null));
    el.addEventListener("pointerup", lift);
    el.addEventListener("pointercancel", lift);
    // Pointerup can open a card under the finger. Do not send the subsequent touch click to its buttons.
    el.addEventListener("touchend", (e) => e.preventDefault(), { passive: false });
    // Right drag pans and a long press is a hold: neither opens the browser's menu
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    let lastPan = -Infinity;
    el.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        // Read first: Firefox reports a wheel's lines as pixels to a page that reads the deltas before the mode
        const { deltaMode } = e;
        const input = wheelInput(e.deltaX, e.deltaY, deltaMode, e.ctrlKey, e.timeStamp - lastPan < 140);
        el.dispatchEvent(new CustomEvent("mapinput", { bubbles: true, detail: input }));
        if (input === "pan") {
          lastPan = e.timeStamp;
          this.interrupt();
          this.controls.smoothTime = DRAG_SMOOTH;
          this.pan(e.deltaX / this.size.h, -e.deltaY / this.size.h);
          return;
        }
        lastPan = -Infinity;
        this.zoomAt(e.clientX, e.clientY, wheelFactor(e.deltaY, deltaMode, e.ctrlKey, this.size.h));
      },
      { passive: false },
    );
    // Safari desktop sends cumulative gesture values. Touchscreens already use pointer events.
    if (matchMedia("(pointer: fine)").matches) {
      let scale = 1,
        rotation = 0;
      for (const name of ["gesturestart", "gesturechange"]) {
        el.addEventListener(
          name,
          (event) => {
            event.preventDefault();
            const e = event as MouseEvent & { scale: number; rotation: number };
            if (name === "gesturechange") {
              if (e.scale > 0 && scale !== e.scale) this.zoomAt(e.clientX, e.clientY, scale / e.scale);
              if (this.mode === "explore" && rotation !== e.rotation) {
                this.interrupt();
                void this.controls.rotate(((rotation - e.rotation) * Math.PI) / 180, 0, true);
              }
            }
            scale = e.scale;
            rotation = e.rotation;
          },
          { passive: false },
        );
      }
    }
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

  private pan(dx: number, dz: number) {
    const c = this.controls;
    this.anchor = null;
    const pos = c.getPosition(this.v1, true);
    const target = c.getTarget(this.v2, true);
    const step = Math.max(pos.distanceTo(target), 3) / this.lens;
    const fwd = this.v3.subVectors(target, pos).setY(0).normalize();
    target.addScaledVector(fwd, dz * step).addScaledVector(this.v4.crossVectors(fwd, UP), dx * step);
    void c.moveTo(target.x, target.y, target.z, true);
    this.refit = null;
  }

  /** Held keys move the camera every frame: even motion, not the keyboard's repeat rate. */
  private stepKeys(dt: number) {
    let dx = 0;
    let dz = 0;
    let zoom = 0;
    let turn = 0,
      tilt = 0;
    for (const code of this.keys) {
      const k = KEYS[code]!;
      dx += k[0];
      dz += k[1];
      zoom += k[2];
      turn += k[3];
      tilt += k[4] ?? 0;
    }
    const c = this.controls;
    c.smoothTime = KEY_SMOOTH;
    if (dx || dz) this.pan(dx * 0.9 * dt, dz * 0.9 * dt);
    if ((turn || tilt) && this.mode === "explore") {
      this.stepIn();
      void c.rotate(turn * 1.5 * dt, tilt * dt, true);
    }
    if (zoom) {
      const m = this.middle();
      this.zoomAt(m.x, m.y, Math.exp(-zoom * 1.5 * dt), KEY_SMOOTH);
    }
  }

  /** Once a frame. True when the camera moved. */
  update(dt: number) {
    this.started = true;
    dt = Math.min(dt, 0.1); // after a hitch the motion carries on; it does not leap to its end
    if (this.keys.size) this.stepKeys(dt);
    const moved = this.controls.update(dt);
    // settled (a cut under reduced motion moves for one frame, and fires no rest event)
    if (this.moving && !moved) {
      this.flying = false;
      this.locate();
    }
    this.moving = moved;
    const cutting = this.see(dt);
    // The controls write the camera every frame, moved or not, so the lift is put back every frame too
    const eye = this.camera.position;
    if (moved) this.lift = liftOver(eye.x, eye.z, this.solids);
    const lift = this.lift * (1 - this.cutOpen);
    if (eye.y < lift) {
      eye.y = lift;
      this.camera.lookAt(this.controls.getTarget(this.v1, false));
    }
    return moved || cutting;
  }

  /** What the camera sees through is cut away: it has come to look at a case from behind the next one. */
  get seesThrough() {
    return this.cutOpen > 0.5;
  }

  /**
   * Sets the near plane: as deep as the cut before an inspected case goes, and otherwise just short of the
   * building, which keeps depth precise from as high up as the plan is seen. True while the cut opens or closes.
   */
  private see(dt: number) {
    const eye = this.camera.position;
    let open = 0;
    let depth = 0;
    if (this.cut) {
      const { col, eye: stand, room } = this.cut;
      const { front } = col;
      const dir = this.controls.getTarget(this.v1, false).sub(eye).normalize();
      const off = this.v2.subVectors(eye, stand);
      open = cutWeight(-dir.dot(front), off.dot(front), Math.abs(off.x * front.z - off.z * front.x));
      depth = open * Math.max(0, this.v2.subVectors(eye, col.center).dot(front) - room);
    }
    const ease = prefersReducedMotion() ? 1 : 1 - Math.exp(-12 * dt);
    const easing = Math.abs(open - this.cutOpen) > 1e-3 || Math.abs(depth - this.cutDepth) > 1e-3;
    this.cutOpen = easing ? this.cutOpen + (open - this.cutOpen) * ease : open;
    this.cutDepth = easing ? this.cutDepth + (depth - this.cutDepth) * ease : depth;
    const away = this.hull.distanceToPoint(eye);
    const near = Math.max(0.05, this.cutDepth, away / 2);
    if (near !== this.camera.near) {
      this.camera.near = near;
      this.camera.far = Math.max(400, away + 100);
      this.camera.updateProjectionMatrix();
    }
    return easing;
  }

  dispose() {
    this.controls.dispose();
  }
}
