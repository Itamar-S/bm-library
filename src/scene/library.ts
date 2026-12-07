// The 3D library: built from the floor plan, lit like a reading room, and able to fly to a shelf.
//
// Scale: 1 SVG unit = 2 cm. World axes: x = SVG x, z = SVG y, y = up. Shelf 1 is the top shelf.

import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  Box3,
  BoxGeometry,
  CircleGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  ExtrudeGeometry,
  Fog,
  Group,
  HemisphereLight,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  PMREMGenerator,
  Quaternion,
  Raycaster,
  RingGeometry,
  Scene,
  Sphere,
  Spherical,
  SpotLight,
  SRGBColorSpace,
  Timer,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
  Shape,
  type Material,
} from "three";
import CameraControls from "camera-controls";
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { circleCenter, findPath } from "./geometry";
import type { Plan } from "./plan";
import { backdropTexture, plankTexture, rng, spineTexture, woodTexture } from "./textures";

CameraControls.install({
  THREE: { Vector2, Vector3, Vector4, Quaternion, Matrix4, Spherical, Box3, Sphere, Raycaster },
});

const S = 0.02; // metres per SVG unit
const CHUNK = 6; // metres per culling cell of the merged case meshes
const GAP = 0.34; // height of one shelf slot
const PLINTH = 0.08;
const BOARD = 0.022;
const TOP = 0.03;
const WALL_H = 1.15; // closed areas are cut at this height, like an architectural model
const GOLD = new Color("#f2c46b");
const ROUND = /^[d-g]\d/; // the round reading areas
const ACCENT = "#7b8697"; // grey-blue counter tops and trim, as in the library
const BASE_FOV = 42;
const PULSE_SECONDS = 4.5;

// Seforim: mostly dark leather and cloth with gilt spines, plus a few brighter modern bindings.
const SEFORIM = [
  "#1a1414",
  "#221a16",
  "#2b1a14",
  "#3a1416",
  "#4a1418",
  "#5c1a1c",
  "#1a2236",
  "#14213d",
  "#1f2d4a",
  "#18301f",
  "#203a26",
  "#3b2716",
  "#4a2f1a",
  "#5a3a20",
  "#2a2a2e",
].map((c) => new Color(c));
const BRIGHT = [
  "#9b2226",
  "#ae2012",
  "#bb3e03",
  "#ca6702",
  "#ee9b00",
  "#0a9396",
  "#005f73",
  "#2456a6",
  "#6a3d9a",
  "#2e8b57",
  "#e9d8a6",
  "#c9b48a",
].map((c) => new Color(c));

interface Column {
  id: string;
  center: Vector3; // floor level
  width: number;
  depth: number;
  angle: number;
  shelves: number;
  /** height of one shelf slot */
  gap: number;
  height: number;
  /** unit vector from the column into the aisle where people stand */
  front: Vector3;
}

interface FocusHit {
  col: string;
  shelf: number;
}

const prefersReducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Annular sector around (cx, cz) from radius ra to rb and angle from to until, standing from y to y + h. */
function arcSlab(
  cx: number,
  cz: number,
  ra: number,
  rb: number,
  from: number,
  until: number,
  y: number,
  h: number,
  pad = 0, // straight ends pushed out this far, parallel to the radius
) {
  const shape = new Shape();
  shape.absarc(cx, cz, rb, from - pad / rb, until + pad / rb, false);
  shape.absarc(cx, cz, ra, until + pad / ra, from - pad / ra, true);
  shape.closePath();
  // Arcs get twice curveSegments points: one per 0.08 rad sags under 3 mm at these radii
  const curveSegments = Math.max(1, Math.ceil((until - from) / 0.16));
  const g = new ExtrudeGeometry(shape, { depth: h, bevelEnabled: false, curveSegments });
  return g.rotateX(Math.PI / 2).translate(0, y + h, 0);
}

/** A round case's row: centre, radius, aisle side (1 outward), and its half ring's radial span and end angles. */
type Arc = { c: Vector3; r: number; face: 1 | -1; r0: number; r1: number; a0: number; a1: number };
const SHELF_D = 0.36; // round cases are 1 m deep in the plan; shelves use the aisle side, the rest is closed

export function webglAvailable(): boolean {
  try {
    return !!document.createElement("canvas").getContext("webgl2");
  } catch {
    return false;
  }
}

export class LibraryScene {
  readonly columns = new Map<string, Column>();
  onColumnClick: ((col: Column | null, screen: { x: number; y: number }) => void) | null = null;

  private renderer: WebGLRenderer;
  private labels: CSS2DRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(42, 1, 0.05, 400);
  private controls: CameraControls;
  private timer = new Timer();
  private floorBox = new Box3();
  private highlight = new Group();
  private hitMesh!: InstancedMesh;
  private hitOrder: Column[] = [];
  private pulse: { mat: MeshBasicMaterial; base: number }[] = [];
  private rings: Mesh[] = [];
  /** Lit only while a shelf is found. Always in the scene: adding a light later recompiles every shader. */
  private spot = new SpotLight("#ffd9a0", 0, 4.5, Math.PI / 7, 0.6, 1.2);
  private focusedAt = 0;
  /** Round cases: the centre and radius of the arc each one stands on. */
  /** Round cases: ring centre, radius, aisle side (1 outward, -1 inward) and how far in their closed body reaches. */
  private arcs = new Map<string, Arc>();
  /** Middle of the entrance door and the way in; the reception desk and pillar by it block the walk */
  private entrance: { at: Vector3; dir: Vector3 } | null = null;
  private obstacles: { c: Vector3; hx: number; hz: number }[] = [];
  private tableSpots: Vector3[] = [];
  private floorMesh!: Mesh;
  private closed: { x: number; z: number }[][] = []; // closed areas' outlines, off the walking route
  private walk: { blocked: Uint8Array; cols: number; rows: number } | null = null;
  private routeMat = new MeshBasicMaterial({ color: "#ffb84a", toneMapped: false, transparent: true, opacity: 0.9 });
  private needsRender = true;
  private insets = { right: 0, bottom: 0 };
  private size = { w: 1, h: 1 };
  private disposed = false;

  constructor(
    private container: HTMLElement,
    plan: Plan,
    shelvesFor: (col: string) => number,
  ) {
    const coarse = matchMedia("(pointer: coarse)").matches;
    this.renderer = new WebGLRenderer({
      antialias: !location.search.includes("aa=0") /* DBG */,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, coarse ? 1.75 : 2));
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false; // the room never moves: draw shadows once
    container.appendChild(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = "scene-labels";
    container.appendChild(this.labels.domElement);

    const bg = new Color("#0e1014");
    this.scene.background = backdropTexture();
    this.scene.fog = new Fog(bg, 45, 110);
    const pmrem = new PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.7;
    pmrem.dispose();

    this.controls = new CameraControls(this.camera, this.renderer.domElement);
    // Wheel and pinch zoom are handled in bindPicking (zoomAt), so both zoom onto what is under the pointer.
    // Two fingers still pan.
    this.controls.mouseButtons.wheel = CameraControls.ACTION.NONE;
    this.controls.touches.two = CameraControls.ACTION.TOUCH_TRUCK;
    this.controls.minDistance = 0.4;
    this.controls.maxDistance = 95;
    this.controls.maxPolarAngle = Math.PI * 0.46;
    this.controls.smoothTime = 0.55;
    this.controls.addEventListener("update", () => (this.needsRender = true));

    this.build(plan, shelvesFor, coarse);
    this.scene.add(this.highlight);
    // The orbit point stays above the floor (zooming at the floor dragged it under), the camera too
    const bounds = this.floorBox.clone().expandByScalar(2);
    bounds.min.y = 0;
    this.controls.setBoundary(bounds);
    this.controls.colliderMeshes = [this.floorMesh];

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.bindPicking();
    this.overview(false);
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.setAnimationLoop(() => this.tick());
  }

  // ---------------------------------------------------------------- building

  private build(plan: Plan, shelvesFor: (col: string) => number, coarse: boolean) {
    const aniso = this.renderer.capabilities.getMaxAnisotropy();
    const w = plan.width * S;
    const d = plan.height * S;
    const toWorld = (x: number, y: number) => new Vector3((x - plan.width / 2) * S, 0, (y - plan.height / 2) * S);
    this.floorBox.set(new Vector3(-w / 2, 0, -d / 2), new Vector3(w / 2, 2.2, d / 2));

    // Floor
    const planks = plankTexture(aniso);
    planks.repeat.set(w / 2.4, d / 2.4);
    const floorMat = new MeshStandardMaterial({ map: planks, roughness: 0.5, metalness: 0, envMapIntensity: 0.7 });
    const floor = (this.floorMesh = new Mesh(new PlaneGeometry(w, d), floorMat));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);
    // The model stands on a dark base, like an architect's maquette
    const base = new Mesh(
      new BoxGeometry(w + 1.2, 0.3, d + 1.2),
      new MeshStandardMaterial({ color: "#1d2026", roughness: 0.8 }),
    );
    base.position.y = -0.17; // top 2 cm under the floor: closer z-fights at overview distance
    base.receiveShadow = true;
    this.scene.add(base);

    // Plan shapes, extruded straight up
    const extrude = (shapes: Shape[], height: number) => {
      if (!shapes.length) return null;
      const g = new ExtrudeGeometry(shapes, {
        depth: height / S,
        bevelEnabled: false,
        curveSegments: 24,
      });
      g.rotateX(Math.PI / 2);
      g.translate(0, height / S, 0);
      g.scale(S, S, S);
      g.translate((-plan.width / 2) * S, 0, (-plan.height / 2) * S);
      return g;
    };
    const add = (g: BufferGeometry | null, mat: Material | Material[], shadows = true) => {
      if (!g) return;
      const m = new Mesh(g, mat);
      m.castShadow = shadows;
      m.receiveShadow = true;
      this.scene.add(m);
    };
    add(extrude(plan.plinths, 0.05), new MeshStandardMaterial({ color: "#9aa0a8", roughness: 0.6 }));
    // Closed areas hold cases too: a flat grey floor zone, not walls that would swallow them
    add(extrude(plan.blocks, 0.012), new MeshStandardMaterial({ color: "#a9a59e", roughness: 0.8 }), false);
    this.closed = plan.blocks.map((b) =>
      b.getPoints(4).map((p) => ({ x: (p.x - plan.width / 2) * S, z: (p.y - plan.height / 2) * S })),
    );

    if (plan.entrance) {
      const { x, y, dx, dy } = plan.entrance;
      this.entrance = { at: toWorld(x, y), dir: new Vector3(dx, 0, dy).normalize() };
    }

    // Outer walls, cut at the same height; the one with the entrance gets a door opening
    const wallMat = new MeshStandardMaterial({ color: "#ece8e0", roughness: 0.85 });
    const T = 0.24;
    for (const [sx, sz, px, pz] of [
      [w + 2 * T, T, 0, -d / 2 - T / 2],
      [w + 2 * T, T, 0, d / 2 + T / 2],
      [T, d, -w / 2 - T / 2, 0],
      [T, d, w / 2 + T / 2, 0],
    ] as const) {
      const e = this.entrance?.at;
      const alongX = sx > sz;
      const onWall = !!e && (alongX ? Math.abs(e.z - pz) : Math.abs(e.x - px)) < T + 0.05;
      const len = alongX ? sx : sz;
      const mid = alongX ? px : pz;
      const door = e ? (alongX ? e.x : e.z) : 0;
      const spans: [number, number][] = onWall
        ? [
            [mid - len / 2, door - 0.5],
            [door + 0.5, mid + len / 2],
          ]
        : [[mid - len / 2, mid + len / 2]];
      for (const [a, b] of spans) {
        const wall = new Mesh(new BoxGeometry(alongX ? b - a : sx, WALL_H, alongX ? sz : b - a), wallMat);
        wall.position.set(alongX ? (a + b) / 2 : px, WALL_H / 2, alongX ? pz : (a + b) / 2);
        wall.castShadow = wall.receiveShadow = true;
        this.scene.add(wall);
      }
    }

    // Columns. The round reading areas (D–G) get one common height, whatever their shelf count.
    const roundMax = Math.max(1, ...plan.columns.filter((c) => ROUND.test(c.id)).map((c) => shelvesFor(c.id)));
    for (const { id, rect } of plan.columns) {
      const shelves = Math.max(1, shelvesFor(id));
      const span = (ROUND.test(id) ? Math.max(roundMax, shelves) : shelves) * GAP;
      this.columns.set(id, {
        id,
        center: toWorld(rect.cx, rect.cy),
        width: rect.width * S,
        depth: rect.depth * S,
        angle: Math.atan2(-rect.uy, rect.ux),
        shelves,
        gap: span / shelves,
        height: PLINTH + span + TOP,
        front: new Vector3(),
      });
    }
    for (const col of this.columns.values()) col.front.copy(this.frontOf(col));
    this.tableSpots = this.buildTables();
    floorMat.aoMap = this.contactShadows(w, d, this.tableSpots);

    for (const [col, arc] of this.ringArcs()) {
      this.arcs.set(col.id, arc);
      const phi = Math.atan2(col.center.z - arc.c.z, col.center.x - arc.c.x);
      col.front.set(Math.cos(phi) * arc.face, 0, Math.sin(phi) * arc.face); // books face the aisle only
    }
    this.buildCases(aniso);
    this.buildBooks(aniso);
    this.buildHitBoxes();
    this.buildLights(w, d, coarse);
  }

  /** Of the two long sides, the one with more free floor in front of it. */
  private frontOf(col: Column): Vector3 {
    const n = new Vector3(Math.sin(col.angle), 0, Math.cos(col.angle)); // local +z
    const clearance = (dir: Vector3) => {
      const probe = col.center.clone().addScaledVector(dir, col.depth / 2 + 0.9);
      let min = Math.min(
        probe.x - this.floorBox.min.x,
        this.floorBox.max.x - probe.x,
        probe.z - this.floorBox.min.z,
        this.floorBox.max.z - probe.z,
      );
      for (const o of this.columns.values()) {
        if (o !== col) min = Math.min(min, probe.distanceTo(o.center) - Math.min(o.width, o.depth) / 2);
      }
      return min;
    };
    return clearance(n) >= clearance(n.clone().negate()) ? n : n.negate();
  }

  private placement(col: Column) {
    return new Matrix4().compose(
      col.center,
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), col.angle),
      new Vector3(1, 1, 1),
    );
  }

  private buildCases(aniso: number) {
    const wood: BufferGeometry[] = [];
    const backs: BufferGeometry[] = []; // centre panels, in shade behind the books
    const accent: BufferGeometry[] = []; // grey-blue tops and end-panel stripes of the round cases
    const tags: BufferGeometry[] = []; // orange label strips on the aisle shelves
    const lips: BufferGeometry[] = []; // green shelf-edge strips of the round cases
    const labels: BufferGeometry[] = []; // their small blue shelf labels
    const box = (
      to: BufferGeometry[],
      sx: number,
      sy: number,
      sz: number,
      x: number,
      y: number,
      z: number,
      m: Matrix4,
    ) => to.push(new BoxGeometry(sx, sy, sz).translate(x, y, z).applyMatrix4(m));

    const ends = this.rowEnds();
    for (const col of this.columns.values()) {
      const arc = this.arcs.get(col.id);
      if (arc) {
        this.curvedCase(col, arc, ends.get(col.id) ?? [], { wood, backs, accent, lips, labels });
        continue;
      }
      const m = this.placement(col);
      const { width: W, depth: D, height: H, shelves: n } = col;
      // Side boards stop under the top: sharing its top face made them z-fight
      box(wood, BOARD, H - TOP, D, -W / 2 + BOARD / 2, (H - TOP) / 2, 0, m);
      box(wood, BOARD, H - TOP, D, W / 2 - BOARD / 2, (H - TOP) / 2, 0, m);
      box(wood, W + 0.02, TOP, D + 0.02, 0, H - TOP / 2, 0, m);
      box(wood, W - 2 * BOARD, PLINTH, D - 0.05, 0, PLINTH / 2, 0, m);
      // centre panel: cases are double-sided
      box(backs, W - 2 * BOARD, H - PLINTH - TOP, 0.012, 0, PLINTH + (H - PLINTH - TOP) / 2, 0, m);
      for (let k = 0; k < n; k++) {
        const y = PLINTH + k * col.gap + BOARD / 2;
        box(wood, W - 2 * BOARD, BOARD, D - 0.01, 0, y, 0, m);
        for (const z of [-1, 1]) box(tags, W - 2 * BOARD, 0.011, 0.003, 0, y, z * (D / 2 - 0.002), m);
      }
    }
    accent.push(...this.roundTops());
    const dark: BufferGeometry[] = [];
    const white: BufferGeometry[] = [];
    if (this.entrance) this.buildEntrance(this.entrance, { wood, accent, dark, white });
    const mat = (o: ConstructorParameters<typeof MeshStandardMaterial>[0]) => new MeshStandardMaterial(o);
    const woodMap = woodTexture(aniso);
    for (const [parts, material] of [
      [wood, mat({ map: woodMap, roughness: 0.45, metalness: 0, envMapIntensity: 1 })],
      [backs, mat({ map: woodMap, color: "#8a7a68", roughness: 0.6, envMapIntensity: 0.5 })],
      [accent, mat({ color: ACCENT, roughness: 0.5 })],
      [tags, mat({ color: "#d9672a", roughness: 0.7 })],
      [lips, mat({ color: "#3c9a4c", roughness: 0.6 })],
      [labels, mat({ color: "#2d6fd2", roughness: 0.5 })],
      [dark, mat({ color: "#1d1e22", roughness: 0.6 })],
      [white, mat({ color: "#ece8e0", roughness: 0.85 })],
    ] as const) {
      // One mesh per 6 m cell: chunks off screen are culled, the rest drawn near to far
      const cells = new Map<string, BufferGeometry[]>();
      for (const g of parts) {
        g.computeBoundingBox();
        const c = g.boundingBox!.getCenter(new Vector3());
        const key = `${Math.floor(c.x / CHUNK)},${Math.floor(c.z / CHUNK)}`;
        // Extruded tops are non-indexed, boxes are indexed: merging needs one kind
        const list = cells.get(key) ?? cells.set(key, []).get(key)!;
        list.push(g.index ? g.toNonIndexed() : g);
      }
      for (const flat of cells.values()) {
        const mesh = new Mesh(mergeGeometries(flat), material);
        flat.forEach((p) => p.dispose());
        mesh.castShadow = parts !== tags && parts !== lips && parts !== labels;
        mesh.receiveShadow = true;
        this.scene.add(mesh);
      }
      parts.forEach((p) => p.dispose());
    }
  }

  private buildBooks(aniso: number) {
    const rand = rng(42);
    const matrices: Matrix4[] = [];
    const colors: Color[] = [];
    const tmp = new Object3D();

    const bent = new Object3D();
    for (const col of this.columns.values()) {
      const m = this.placement(col);
      const arc = this.arcs.get(col.id);
      const phi = arc ? Math.atan2(col.center.z - arc.c.z, col.center.x - arc.c.x) : 0;
      // Straight cases place books along their length; round cases bend that line onto their arc
      const place = (o: Object3D) => {
        if (!arc) return new Matrix4().multiplyMatrices(m, o.matrix);
        const rb = arc.r + o.position.z;
        const th = phi + o.position.x / arc.r;
        bent.position.set(arc.c.x + rb * Math.cos(th), o.position.y, arc.c.z + rb * Math.sin(th));
        bent.rotation.set(0, -Math.PI / 2 - th + o.rotation.y, o.rotation.z);
        bent.scale.copy(o.scale);
        bent.updateMatrix();
        return bent.matrix.clone();
      };
      const inner = col.width - 2 * BOARD - 0.01;
      const rowDepth = Math.min(0.26, (arc ? SHELF_D : col.depth / 2) - 0.03); // round cases are single-sided
      for (let k = 0; k < col.shelves; k++) {
        const base = PLINTH + k * col.gap + BOARD;
        const maxH = col.gap - BOARD - 0.025;
        for (const side of arc ? [arc.face] : [1, -1]) {
          // Books only have faces that can be seen: turn each so its front (+z) faces the aisle.
          // A half turn mirrors local x, so a lean flips sign to keep resting on the neighbour.
          const flip = arc ? side > 0 : side < 0;
          const ry = flip ? Math.PI : 0;
          const ls = flip ? -1 : 1;
          const tall = rand() < 0.3; // some shelves hold folio volumes (Shas, Rambam)
          const fill = rand() < 0.03 ? 0.3 + rand() * 0.2 : 0.82 + rand() * 0.17; // shelves are full, as in the library
          const end = -inner / 2 + inner * fill;
          let x = -inner / 2 + rand() * 0.03;
          while (x < end) {
            // A set (Shas, Mishnah Berurah...) is a run of identical volumes; otherwise a single sefer
            const run = rand() < 0.55 ? 3 + Math.floor(rand() * 10) : 1;
            const t = run > 1 ? 0.03 + rand() * 0.025 : 0.02 + rand() * rand() * 0.05;
            const h = Math.min(maxH, tall ? 0.29 + rand() * 0.06 : 0.2 + rand() * 0.07);
            const dd = Math.min(rowDepth, 0.15 + rand() * 0.1);
            const set = rand() < 0.9 ? SEFORIM : BRIGHT;
            const color = set[Math.floor(rand() * set.length)]!.clone();
            color.offsetHSL((rand() - 0.5) * 0.02, (rand() - 0.5) * 0.1, (rand() - 0.75) * 0.08);
            for (let i = 0; i < run && x + t < Math.min(end, inner / 2); i++) {
              tmp.position.set(x + t / 2, base + h / 2, side * (col.depth / 2 - 0.012 - dd / 2));
              tmp.rotation.set(0, ry, 0);
              tmp.scale.set(t, h, dd);
              tmp.updateMatrix();
              matrices.push(place(tmp));
              colors.push(run > 1 ? color.clone().offsetHSL(0, 0, (rand() - 0.5) * 0.015) : color);
              x += t + 0.0012;
            }
            if (x + t >= Math.min(end, inner / 2)) break; // the last volume does not fit
            if (rand() < 0.02) x += 0.02 + rand() * 0.05; // a gap where books were taken out
          }
          // Free space at the end of a row: sometimes a few volumes lie flat in a stack
          const room = inner / 2 - x;
          if (room > 0.32 && rand() < 0.3) {
            const len = 0.24 + rand() * 0.04;
            const dd = Math.min(rowDepth, 0.17 + rand() * 0.06);
            let y = base;
            for (let i = 0, n = 2 + Math.floor(rand() * 3); i < n; i++) {
              const t = 0.03 + rand() * 0.03;
              const l = len - rand() * 0.03;
              tmp.position.set(
                x + 0.02 + l / 2 + (rand() - 0.5) * 0.015,
                y + t / 2,
                side * (col.depth / 2 - 0.012 - dd / 2),
              );
              tmp.rotation.set(0, ry, 0);
              tmp.scale.set(l, t, dd);
              tmp.updateMatrix();
              matrices.push(place(tmp));
              colors.push(SEFORIM[Math.floor(rand() * SEFORIM.length)]!.clone());
              y += t;
            }
          }
          // The last book leans into the free space when there is room for it
          else if (x < inner / 2 - 0.12 && rand() < 0.2) {
            const t = 0.03 + rand() * 0.02;
            const h = Math.min(maxH, 0.21 + rand() * 0.06);
            const dd = Math.min(rowDepth, 0.17 + rand() * 0.06);
            const lean = 0.1 + rand() * 0.1;
            // Pivot on the bottom corner: the top corner touches the neighbour, the base sits on the shelf
            tmp.position.set(
              x + (h / 2) * Math.sin(lean) + (t / 2) * Math.cos(lean),
              base + (h / 2) * Math.cos(lean) + (t / 2) * Math.sin(lean),
              side * (col.depth / 2 - 0.012 - dd / 2),
            );
            tmp.rotation.set(0, ry, lean * ls); // top rests against its neighbour
            tmp.scale.set(t, h, dd);
            tmp.updateMatrix();
            matrices.push(place(tmp));
            colors.push(SEFORIM[Math.floor(rand() * SEFORIM.length)]!.clone());
          }
        }
      }
    }

    // Books per 5 m floor cell, so cells off screen are skipped
    const box = new BoxGeometry(1, 1, 1); // faces: +x, -x, +y, -y, +z, -z
    const faces = (keep: number[]) => {
      const g = box.clone();
      const idx = g.index!.array;
      g.setIndex(keep.flatMap((f) => Array.from(idx.slice(f * 6, f * 6 + 6))));
      g.clearGroups();
      return g;
    };
    const geo = faces([0, 1, 2, 4]); // no back (against the case) or bottom (on the shelf)
    box.dispose();
    const mat = new MeshStandardMaterial({ map: spineTexture(aniso), roughness: 0.78, metalness: 0.02 });
    const CELL = 5;
    const cells = new Map<string, number[]>();
    matrices.forEach((mx, i) => {
      const key = `${Math.floor(mx.elements[12]! / CELL)},${Math.floor(mx.elements[14]! / CELL)}`;
      const ids = cells.get(key);
      if (ids) ids.push(i);
      else cells.set(key, [i]);
    });
    for (const ids of cells.values()) {
      const mesh = new InstancedMesh(geo, mat, ids.length);
      ids.forEach((id, k) => {
        mesh.setMatrixAt(k, matrices[id]!);
        mesh.setColorAt(k, colors[id]!);
      });
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      this.scene.add(mesh);
    }
  }

  /** Which ends of each row of round cases are open ends (they get a solid striped end panel). */
  private rowEnds() {
    const ends = new Map<string, (-1 | 1)[]>();
    for (const { center: c, cols } of this.ringRows()) {
      const ang = (col: Column) => Math.atan2(col.center.z - c.z, col.center.x - c.x);
      const mid = Math.atan2(
        cols.reduce((t, col) => t + Math.sin(ang(col)), 0),
        cols.reduce((t, col) => t + Math.cos(ang(col)), 0),
      );
      const rel = (col: Column) => Math.atan2(Math.sin(ang(col) - mid), Math.cos(ang(col) - mid));
      const sorted = [...cols].sort((a, b) => rel(a) - rel(b));
      const first = sorted[0]!,
        last = sorted.at(-1)!;
      ends.set(first.id, [...(ends.get(first.id) ?? []), -1]);
      ends.set(last.id, [...(ends.get(last.id) ?? []), 1]);
    }
    return ends;
  }

  /**
   * A round case built like the real ones: curved shelves and back, radial dividers, a recessed grey
   * kick plate, and a solid maple end panel with grey stripes where a row ends.
   */
  private curvedCase(
    col: Column,
    arc: Arc,
    ends: (-1 | 1)[],
    to: Record<"wood" | "backs" | "accent" | "lips" | "labels", BufferGeometry[]>,
  ) {
    const { c, r, face } = arc;
    const phi = Math.atan2(col.center.z - c.z, col.center.x - c.x);
    const half = col.width / 2 / r;
    const wrap = (a: number) => phi + Math.atan2(Math.sin(a - phi), Math.cos(a - phi));
    // The row's end case reaches the half ring's common end line, so both rows finish flush
    const a0 = ends.includes(-1) ? wrap(arc.a0) : phi - half;
    const a1 = ends.includes(1) ? wrap(arc.a1) : phi + half;
    const r0 = r - col.depth / 2,
      r1 = r + col.depth / 2;
    const H = col.height - TOP;
    const dBoard = BOARD / r; // a board's thickness as an angle

    const sector = (ra: number, rb: number, from: number, until: number, y: number, h: number) =>
      arcSlab(c.x, c.z, ra, rb, from, until, y, h);
    // Board standing along the radius at angle a from ra to rb, pushed sideways by t
    const radial = (a: number, ra: number, rb: number, y: number, h: number, thick: number, t = 0) => {
      const rm = (ra + rb) / 2;
      return new BoxGeometry(rb - ra, h, thick)
        .rotateY(-a)
        .translate(c.x + rm * Math.cos(a) - t * Math.sin(a), y + h / 2, c.z + rm * Math.sin(a) + t * Math.cos(a));
    };

    to.wood.push(radial(a0 + dBoard / 2, r0, r1, 0, H, BOARD), radial(a1 - dBoard / 2, r0, r1, 0, H, BOARD));
    // Single-sided, shelves as deep as real ones: a closed back behind them
    const aisle = face > 0 ? r1 : r0;
    const back = aisle - face * SHELF_D;
    const [s0, s1] = face > 0 ? [back, r1 - 0.005] : [r0 + 0.005, back];
    to.backs.push(
      sector(Math.min(back, back - face * 0.012), Math.max(back, back - face * 0.012), a0 + dBoard, a1 - dBoard, 0, H),
    );
    // Kick plate set back from the aisle, grey like the library's
    to.accent.push(sector(face > 0 ? r0 : r0 + 0.04, face > 0 ? r1 - 0.04 : r1, a0 + dBoard, a1 - dBoard, 0, PLINTH));
    for (let k = 0; k < col.shelves; k++) {
      const y = PLINTH + k * col.gap;
      to.wood.push(sector(s0, s1, a0 + dBoard, a1 - dBoard, y, BOARD));
      // Green strip on the aisle edge, with a blue label in the middle, as in the library
      const edge = face > 0 ? s1 : s0;
      to.lips.push(sector(edge - 0.002, edge + 0.002, a0 + dBoard, a1 - dBoard, y - 0.002, BOARD + 0.004));
      const tag = 0.025 / r;
      to.labels.push(
        sector(edge + face * 0.002 - 0.0015, edge + face * 0.002 + 0.0015, phi - tag, phi + tag, y + 0.002, 0.014),
      );
    }
    // One flat end panel per half ring end, across both rows (drawn with the outer row)
    for (const side of face > 0 ? ends : []) {
      const a = side < 0 ? a0 : a1;
      const out = side * 0.016; // the panel sits just outside the case end
      const ra = arc.r0 - 0.01;
      const rb = arc.r1 + 0.01;
      to.wood.push(radial(a, ra, rb, 0, H, 0.03, out));
      const inset = (rb - ra) * 0.07;
      for (let i = 1; i <= 4; i++)
        for (const f of [1, -1])
          // stripes on both faces
          to.accent.push(radial(a, ra + inset, rb - inset, (H * i) / 5, 0.022, 0.004, out + f * side * 0.017));
    }
  }

  /**
   * The round areas: each letter (d1 to d12) is a half ring made of two concentric rows of cases,
   * d1 to d6 outside and d7 to d12 inside. Returns every row with its own exactly fitted centre.
   */
  private ringRows() {
    const halves = new Map<string, Column[]>();
    for (const col of this.columns.values()) {
      if (ROUND.test(col.id)) halves.set(col.id[0]!, [...(halves.get(col.id[0]!) ?? []), col]);
    }
    const rows: { half: string; center: Vector3; r: number; cols: Column[] }[] = [];
    for (const [half, cols] of halves) {
      const rough = circleCenter(cols.map((col) => ({ x: col.center.x, y: col.center.z })));
      if (!rough) continue;
      const depth = Math.max(...cols.map((col) => col.depth));
      const dist = (col: Column) => Math.hypot(col.center.x - rough.x, col.center.z - rough.y);
      const groups: Column[][] = [];
      for (const col of [...cols].sort((a, b) => dist(a) - dist(b))) {
        const g = groups.at(-1);
        if (g && dist(col) - dist(g[0]!) < depth / 2) g.push(col);
        else groups.push([col]);
      }
      for (const g of groups) {
        const fit = g.length >= 3 ? circleCenter(g.map((col) => ({ x: col.center.x, y: col.center.z }))) : rough;
        if (!fit) continue;
        const center = new Vector3(fit.x, 0, fit.y);
        const r = g.reduce((t, col) => t + center.distanceTo(col.center.clone().setY(0)), 0) / g.length;
        rows.push({ half, center, r, cols: g });
      }
    }
    return rows;
  }

  /** Every round case with its row's arc: the outer row of a half ring closes the space up to the inner row's back. */
  private ringArcs() {
    const rows = this.ringRows();
    const out = new Map<Column, Arc>();
    for (const half of new Set(rows.map((row) => row.half))) {
      const mine = rows.filter((row) => row.half === half);
      const c = mine[0]!.center;
      const edges: number[] = [];
      let r0 = Infinity;
      let r1 = 0;
      for (const row of mine)
        for (const col of row.cols) {
          const phi = Math.atan2(col.center.z - c.z, col.center.x - c.x);
          edges.push(phi - col.width / 2 / row.r, phi + col.width / 2 / row.r);
          r0 = Math.min(r0, row.r - col.depth / 2);
          r1 = Math.max(r1, row.r + col.depth / 2);
        }
      // Unwrap around the mean so a half crossing ±π stays one range; both rows end on the same line
      const mid = Math.atan2(
        edges.reduce((t, a) => t + Math.sin(a), 0),
        edges.reduce((t, a) => t + Math.cos(a), 0),
      );
      const rel = edges.map((a) => Math.atan2(Math.sin(a - mid), Math.cos(a - mid)));
      const a0 = mid + Math.min(...rel);
      const a1 = mid + Math.max(...rel);
      const outer = Math.max(...mine.map((row) => row.r));
      for (const row of mine) {
        const face = row.r === outer ? 1 : -1;
        for (const col of row.cols) out.set(col, { c, r: row.r, face, r0, r1, a0, a1 });
      }
    }
    return out;
  }

  /** Solid curved counter tops over each half ring, closing the space between its two rows. */
  private roundTops(): BufferGeometry[] {
    const halves = new Map<string, { arc: Arc; H: number }>();
    for (const { half, cols } of this.ringRows())
      for (const col of cols) {
        const h = halves.get(half) ?? { arc: this.arcs.get(col.id)!, H: 0 };
        h.H = Math.max(h.H, col.height);
        halves.set(half, h);
      }
    // One counter over the whole half ring, overhanging the aisles by 2 cm and covering the end panels
    return [...halves.values()].map(({ arc: { c, r0, r1, a0, a1 }, H }) =>
      arcSlab(c.x, c.z, r0 - 0.02, r1 + 0.02, a0, a1, H, TOP, 0.05),
    );
  }

  /**
   * The way in, as in the video: a door in a short wall, and on the left as you enter the reception
   * desk (tall maple front with grey stripes, a low work top behind it with a computer and a chair).
   */
  private buildEntrance(
    { at: e, dir }: { at: Vector3; dir: Vector3 },
    to: Record<"wood" | "accent" | "dark" | "white", BufferGeometry[]>,
  ) {
    // Local frame: x to the right of the way in, z back towards the door (so -z is walking in)
    const yaw = Math.atan2(-dir.x, -dir.z);
    const right = new Vector3(-dir.z, 0, dir.x);
    const world = (x: number, z: number) => e.clone().addScaledVector(right, x).addScaledVector(dir, -z);
    const box = (list: BufferGeometry[], sx: number, sy: number, sz: number, x: number, y: number, z: number) => {
      const p = world(x, z);
      list.push(new BoxGeometry(sx, sy, sz).rotateY(yaw).translate(p.x, y, p.z));
    };
    // Footprint for the walking route (the frame only ever turns in quarter turns)
    const block = (x: number, z: number, hx: number, hz: number) => {
      const turned = Math.abs(dir.x) > Math.abs(dir.z);
      this.obstacles.push({ c: world(x, z), hx: turned ? hz : hx, hz: turned ? hx : hz });
    };
    const half = 0.5; // door opening
    for (const x of [-half, half]) box(to.wood, 0.06, WALL_H + 0.02, 0.3, x, (WALL_H + 0.02) / 2, 0); // jambs
    // Maple door leaf standing open against the wall, with its narrow glass strip
    box(to.wood, 0.04, WALL_H, 0.9, -half + 0.03, WALL_H / 2, -0.6);
    box(to.dark, 0.044, WALL_H * 0.7, 0.1, -half + 0.03, WALL_H * 0.5, -0.93);
    box(to.dark, 1.1, 0.008, 0.7, 0, 0.004, -0.55); // door mat

    // Reception desk ahead on the left, its striped front facing the door, a white pillar beside it
    box(to.white, 0.45, WALL_H, 0.45, 0.35, WALL_H / 2, -3.7);
    block(0.35, -3.7, 0.23, 0.23);
    const dx = -1.2;
    const dz = -3.1;
    // Desk-local x runs from the work side to the front (towards the door), local z along its length
    const at = (list: BufferGeometry[], sx: number, sy: number, sz: number, x: number, y: number, z: number) =>
      box(list, sz, sy, sx, dx + z, y, dz + x);
    const L = 1.6;
    at(to.wood, 0.04, 1.08, L, 0.29, 0.54, 0); // tall front
    for (const y of [0.32, 0.52, 0.72]) at(to.accent, 0.006, 0.035, L - 0.12, 0.313, y, 0);
    at(to.wood, 0.22, 0.03, L + 0.04, 0.22, 1.095, 0); // ledge on top of the front
    at(to.wood, 0.6, 0.03, L, 0, 0.74, 0); // work top
    for (const z of [-1, 1]) at(to.wood, 0.6, 0.74, 0.03, 0, 0.37, z * (L / 2 - 0.015));
    at(to.dark, 0.03, 0.3, 0.5, 0.12, 0.98, 0.2); // monitor
    at(to.dark, 0.02, 0.2, 0.05, 0.13, 0.84, 0.2);
    at(to.dark, 0.16, 0.015, 0.42, -0.08, 0.763, 0.2); // keyboard
    // Black office chair behind the desk
    at(to.dark, 0.44, 0.05, 0.44, -0.55, 0.47, 0.15);
    at(to.dark, 0.04, 0.42, 0.42, -0.76, 0.74, 0.15);
    for (const [x, z] of [
      [-0.35, -0.05],
      [-0.75, -0.05],
      [-0.35, 0.35],
      [-0.75, 0.35],
    ] as const)
      at(to.dark, 0.025, 0.45, 0.025, x, 0.225, z);
    block(dx, dz - 0.25, L / 2, 0.6);

    const el = document.createElement("div");
    el.className = "scene-label scene-label-entry";
    el.textContent = "כניסה";
    const tag = new CSS2DObject(el);
    tag.position.set(e.x, WALL_H + 0.5, e.z);
    this.scene.add(tag);
  }

  /** Walkable floor at 20 cm cells: cases, tables, the desk and walls are in the way. */
  private walkGrid() {
    if (this.walk) return this.walk;
    const CELL = 0.2;
    const { min, max } = this.floorBox;
    const cols = Math.ceil((max.x - min.x) / CELL);
    const rows = Math.ceil((max.z - min.z) / CELL);
    const blocked = new Uint8Array(cols * rows);
    // Mark the cells inside each obstacle's reach, testing only its bounding box
    const mark = (cx: number, cz: number, reach: number, inside: (x: number, z: number) => boolean) => {
      const i0 = Math.max(0, Math.floor((cx - reach - min.x) / CELL));
      const i1 = Math.min(cols - 1, Math.floor((cx + reach - min.x) / CELL));
      const j0 = Math.max(0, Math.floor((cz - reach - min.z) / CELL));
      const j1 = Math.min(rows - 1, Math.floor((cz + reach - min.z) / CELL));
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++)
          if (inside(min.x + (i + 0.5) * CELL, min.z + (j + 0.5) * CELL)) blocked[j * cols + i] = 1;
    };
    for (const col of this.columns.values()) {
      const cos = Math.cos(col.angle);
      const sin = Math.sin(col.angle);
      const hw = col.width / 2 + 0.25;
      const hd = col.depth / 2 + 0.25;
      mark(col.center.x, col.center.z, Math.hypot(hw, hd), (x, z) => {
        const dx = x - col.center.x;
        const dz = z - col.center.z;
        return Math.abs(dx * cos - dz * sin) < hw && Math.abs(dx * sin + dz * cos) < hd;
      });
    }
    for (const poly of this.closed) {
      const xs = poly.map((p) => p.x);
      const zs = poly.map((p) => p.z);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const cz = (Math.min(...zs) + Math.max(...zs)) / 2;
      const reach = Math.max(Math.max(...xs) - cx, Math.max(...zs) - cz);
      // Even-odd rule: a point is inside when a ray from it crosses the outline an odd number of times
      mark(cx, cz, reach, (x, z) => {
        let inside = false;
        for (let k = 0, l = poly.length - 1; k < poly.length; l = k++) {
          const a = poly[k]!;
          const b = poly[l]!;
          if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
        }
        return inside;
      });
    }
    for (const t of this.tableSpots) mark(t.x, t.z, 1.2, (x, z) => Math.hypot(x - t.x, z - t.z) < 1.2);
    for (const o of this.obstacles)
      mark(
        o.c.x,
        o.c.z,
        Math.max(o.hx, o.hz) + 0.2,
        (x, z) => Math.abs(x - o.c.x) < o.hx + 0.2 && Math.abs(z - o.c.z) < o.hz + 0.2,
      );
    this.walk = { blocked, cols, rows };
    return this.walk;
  }

  /** Amber dots on the floor from the entrance to the aisle in front of the case. */
  private addRoute(col: Column) {
    if (!this.entrance) return;
    const CELL = 0.2;
    const { min } = this.floorBox;
    const { blocked, cols, rows } = this.walkGrid();
    const cell = (v: Vector3): [number, number] => [
      Math.min(cols - 1, Math.max(0, Math.floor((v.x - min.x) / CELL))),
      Math.min(rows - 1, Math.max(0, Math.floor((v.z - min.z) / CELL))),
    ];
    // Nearest walkable cell, searching outward ring by ring
    const near = ([i, j]: [number, number]): [number, number] | null => {
      for (let r = 0; r < 12; r++)
        for (let di = -r; di <= r; di++)
          for (let dj = -r; dj <= r; dj++) {
            if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
            const a = i + di;
            const b = j + dj;
            if (a >= 0 && b >= 0 && a < cols && b < rows && !blocked[b * cols + a]) return [a, b];
          }
      return null;
    };
    const door = this.entrance.at;
    const start = near(cell(door.clone().addScaledVector(this.entrance.dir, 0.45)));
    const goal = near(cell(col.center.clone().addScaledVector(col.front, col.depth / 2 + 0.5)));
    const path = start && goal && findPath(blocked, cols, rows, start, goal);
    if (!path) return;
    const pts = [
      door.clone(),
      ...path.map(([i, j]) => new Vector3(min.x + (i + 0.5) * CELL, 0, min.z + (j + 0.5) * CELL)),
    ];
    const dots: Vector3[] = [];
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1]!;
      const b = pts[k]!;
      const len = a.distanceTo(b);
      for (let t = dots.length ? 0.3 : 0.25; t < len; t += 0.3) dots.push(a.clone().lerp(b, t / len));
    }
    const mesh = new InstancedMesh(new CircleGeometry(0.06, 16).rotateX(-Math.PI / 2), this.routeMat, dots.length);
    const m = new Matrix4();
    dots.forEach((p, k) => mesh.setMatrixAt(k, m.makeTranslation(p.x, 0.016, p.z)));
    this.highlight.add(mesh);
  }

  /** A round table with black office chairs in the middle of each round reading area. */
  private buildTables(): Vector3[] {
    const top: BufferGeometry[] = [];
    const black: BufferGeometry[] = [];
    // Two half rings facing each other make one reading circle: its table stands between their centres
    const halves = new Map<string, { center: Vector3; cols: Column[] }>();
    for (const row of this.ringRows()) {
      const h = halves.get(row.half);
      if (!h) halves.set(row.half, { center: row.center.clone(), cols: [...row.cols] });
      else h.cols.push(...row.cols); // rows share a centre
    }
    const circles: { center: Vector3; cols: Column[] }[] = [];
    for (const { center, cols } of halves.values()) {
      const twin = circles.find((c) => c.center.distanceTo(center) < 4);
      if (twin) {
        twin.center.lerp(center, 0.5);
        twin.cols.push(...cols);
      } else circles.push({ center, cols: [...cols] });
    }
    const placed: Vector3[] = [];
    for (const { center: c, cols } of circles) {
      const room = Math.min(...cols.map((col) => c.distanceTo(col.center) - col.depth / 2));
      if (room < 1.5) continue; // no space for table and chairs
      placed.push(c);
      const R = 0.62;
      const at = (g: BufferGeometry, x: number, y: number, z: number) => g.translate(c.x + x, y, c.z + z);
      top.push(at(new CylinderGeometry(R, R, 0.04, 48), 0, 0.74, 0));
      top.push(at(new CylinderGeometry(0.06, 0.08, 0.7, 16), 0, 0.37, 0));
      top.push(at(new CylinderGeometry(0.3, 0.3, 0.03, 32), 0, 0.015, 0));
      const n = 5;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + 0.3;
        const r = R + 0.32;
        const rot = new Matrix4().makeRotationY(-a + Math.PI / 2);
        const place = (g: BufferGeometry) =>
          black.push(g.applyMatrix4(rot).translate(c.x + Math.cos(a) * r, 0, c.z + Math.sin(a) * r));
        place(new BoxGeometry(0.48, 0.08, 0.46).translate(0, 0.48, 0)); // seat
        place(new BoxGeometry(0.46, 0.5, 0.06).translate(0, 0.8, 0.22)); // back, away from the table
        place(new CylinderGeometry(0.03, 0.03, 0.42, 8).translate(0, 0.23, 0));
        place(new CylinderGeometry(0.28, 0.28, 0.03, 5).translate(0, 0.04, 0)); // five-star base
      }
    }
    if (!top.length) return placed;
    for (const [parts, material] of [
      [top, new MeshStandardMaterial({ color: "#5f6b7c", roughness: 0.45 })],
      [black, new MeshStandardMaterial({ color: "#16171a", roughness: 0.7 })],
    ] as const) {
      const mesh = new Mesh(mergeGeometries(parts), material);
      parts.forEach((p) => p.dispose());
      mesh.castShadow = mesh.receiveShadow = true;
      this.scene.add(mesh);
    }
    return placed;
  }

  /** Soft dark footprints under cases and tables, baked once into the floor's ambient occlusion. */
  private contactShadows(w: number, d: number, tables: Vector3[]): CanvasTexture {
    const ppm = 24; // pixels per metre
    const c = document.createElement("canvas");
    c.width = Math.ceil(w * ppm);
    c.height = Math.ceil(d * ppm);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    // Blur via the shadow of shapes drawn off canvas: works in every browser, unlike ctx.filter
    const off = c.width + 100;
    ctx.shadowOffsetX = off;
    ctx.shadowBlur = 10;
    ctx.shadowColor = "rgba(0,0,0,.7)";
    for (const col of this.columns.values()) {
      ctx.save();
      ctx.translate((col.center.x + w / 2) * ppm - off, (col.center.z + d / 2) * ppm);
      ctx.rotate(-col.angle);
      ctx.fillRect(
        (-col.width / 2 - 0.08) * ppm,
        (-col.depth / 2 - 0.08) * ppm,
        (col.width + 0.16) * ppm,
        (col.depth + 0.16) * ppm,
      );
      ctx.restore();
    }
    ctx.shadowColor = "rgba(0,0,0,.35)";
    ctx.shadowBlur = 18;
    for (const t of tables) {
      ctx.beginPath();
      ctx.arc((t.x + w / 2) * ppm - off, (t.z + d / 2) * ppm, 1.15 * ppm, 0, Math.PI * 2);
      ctx.fill();
    }
    return new CanvasTexture(c); // linear data, not colour
  }

  private buildHitBoxes() {
    this.hitOrder = [...this.columns.values()];
    this.hitMesh = new InstancedMesh(
      new BoxGeometry(1, 1, 1),
      new MeshBasicMaterial({ visible: false }),
      this.hitOrder.length,
    );
    const tmp = new Object3D();
    this.hitOrder.forEach((col, i) => {
      tmp.position.set(col.center.x, col.height / 2, col.center.z);
      tmp.rotation.set(0, col.angle, 0);
      tmp.scale.set(col.width, col.height, col.depth);
      tmp.updateMatrix();
      this.hitMesh.setMatrixAt(i, tmp.matrix);
    });
    this.hitMesh.computeBoundingSphere();
    this.scene.add(this.hitMesh);
  }

  private buildLights(w: number, d: number, coarse: boolean) {
    this.scene.add(new HemisphereLight("#fff6ea", "#7a6048", 0.85));
    const sun = new DirectionalLight("#ffecd2", 2.0);
    sun.position.set(-w * 0.6, 26, -d * 0.25);
    sun.castShadow = true;
    const size = coarse ? 1024 : 2048;
    sun.shadow.mapSize.set(size, size);
    const cam = sun.shadow.camera;
    const r = Math.hypot(w, d) / 2 + 1;
    cam.left = cam.bottom = -r;
    cam.right = cam.top = r;
    cam.near = 1;
    cam.far = 80;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    sun.shadow.radius = 3;
    this.scene.add(sun, sun.target, this.spot, this.spot.target);
  }

  // ---------------------------------------------------------------- camera

  /** The whole library, long side across the screen. */
  overview(animate = true) {
    this.flyToken++;
    this.controls.smoothTime = 0.55;
    const portrait = this.size.h > this.size.w;
    const c = this.floorBox.getCenter(new Vector3());
    const span = portrait ? this.floorBox.max.z - this.floorBox.min.z : this.floorBox.max.x - this.floorBox.min.x;
    const dist = Math.max(28, span * (portrait ? 1.05 : 0.8));
    const dir = portrait ? new Vector3(0.35, 1.1, 1) : new Vector3(1, 1.15, 0.3);
    const pos = c.clone().addScaledVector(dir.normalize(), dist);
    void this.controls.setLookAt(pos.x, pos.y, pos.z, c.x, 0, c.z, animate && !prefersReducedMotion());
  }

  /** Highlight the shelves and fly there. */
  focus(hits: FocusHit[], label: string) {
    this.clearFocus();
    const cols = [...new Set(hits.map((h) => h.col))].map((id) => this.columns.get(id)).filter((c) => !!c);
    if (!cols.length) return false;

    for (const h of hits) {
      const col = this.columns.get(h.col);
      if (col) this.addShelfGlow(col, Math.min(Math.max(h.shelf, 1), col.shelves), h === hits[0]);
    }
    // Several beams add up to white when seen from above: share the brightness out
    for (const col of cols) this.addBeacon(col, 0.4 / Math.sqrt(cols.length));
    this.focusedAt = this.timer.getElapsed();
    this.addLabel(cols[0]!, label);
    this.addRoute(cols[0]!);

    const animate = !prefersReducedMotion();
    if (cols.length === 1) {
      const col = cols[0]!;
      const shelf = Math.min(Math.max(hits[0]!.shelf, 1), col.shelves);
      const target = this.shelfCenter(col, shelf);
      // Far enough back to see the whole case in the visible part of the canvas
      const tan = Math.tan((BASE_FOV * Math.PI) / 360) / this.size.h;
      const tanW = tan * (this.size.w - this.insets.right);
      const tanH = tan * (this.size.h - this.insets.bottom);
      const dist = Math.min(9, Math.max((col.width * 0.85) / tanW, 0.6 / tanH));
      // In a narrow aisle the case opposite is in the way: rise until the view clears its top
      let y = target.y + 0.35;
      const ray = new Raycaster(target, col.front, 0, dist);
      const block = ray.intersectObject(this.hitMesh).find((h) => this.hitOrder[h.instanceId!] !== col);
      if (block) {
        const other = this.hitOrder[block.instanceId!]!;
        y = Math.max(y, target.y + ((other.height + 0.2 - target.y) * dist) / Math.max(block.distance, 0.3));
      }
      const pos = target.clone().addScaledVector(col.front, dist).setY(y);
      pos.addScaledVector(new Vector3(-col.front.z, 0, col.front.x), dist * 0.12); // slight angle reads as 3D
      this.flyTo(pos, target, animate);
    } else {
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
      // Fit the group into the visible part of the canvas, in whichever direction is narrower (portrait phones)
      const tan = Math.tan((BASE_FOV * Math.PI) / 360) / this.size.h;
      const fit = Math.min(tan * (this.size.w - this.insets.right), tan * (this.size.h - this.insets.bottom));
      const dist = (r / Math.sin(Math.atan(fit))) * 0.9;
      const pos = c.clone().addScaledVector(dir, dist);
      this.flyTo(pos, c.clone().setY(c.y * 0.5), animate);
    }
    this.needsRender = true;
    return true;
  }

  private flyToken = 0;

  /** A swoop rather than a slide: lift up and over the shelves, then dive in. */
  private flyTo(pos: Vector3, target: Vector3, animate: boolean) {
    const token = ++this.flyToken;
    const set = (p: Vector3, t: Vector3, smooth: boolean) =>
      void this.controls.setLookAt(p.x, p.y, p.z, t.x, t.y, t.z, smooth);
    if (!animate) return set(pos, target, false);
    const from = this.camera.position.clone();
    const lift = Math.min(7, from.distanceTo(pos) * 0.22);
    const mid = from
      .clone()
      .lerp(pos, 0.55)
      .setY(Math.max(from.y, pos.y) + lift);
    const midTarget = this.controls.getTarget(new Vector3()).lerp(target, 0.7);
    this.controls.smoothTime = 0.26;
    set(mid, midTarget, true);
    setTimeout(() => {
      if (token !== this.flyToken) return;
      this.controls.smoothTime = 0.42;
      set(pos, target, true);
    }, 240);
  }

  get hasFocus() {
    return this.highlight.children.length > 0;
  }

  clearFocus() {
    this.highlight.traverse((o) => {
      if (o instanceof CSS2DObject) o.element.remove();
      if (o instanceof Mesh) o.geometry.dispose();
    });
    this.highlight.clear();
    this.spot.intensity = 0;
    this.pulse = [];
    this.rings = [];
    this.needsRender = true;
  }

  /** Room the panel or bottom sheet takes over the canvas, so the view centres in what is visible. */
  setInsets(right: number, bottom: number) {
    this.insets = { right, bottom };
    this.updateProjection();
  }

  private shelfCenter(col: Column, shelf: number) {
    const y = PLINTH + (col.shelves - shelf) * col.gap + col.gap / 2 + BOARD / 2;
    return col.center
      .clone()
      .setY(y)
      .addScaledVector(col.front, col.depth / 4);
  }

  // ---------------------------------------------------------------- highlight

  private addShelfGlow(col: Column, shelf: number, lit: boolean) {
    const m = this.placement(col);
    const y = PLINTH + (col.shelves - shelf) * col.gap + BOARD;
    const h = col.gap - BOARD;
    const sign = col.front.dot(new Vector3(Math.sin(col.angle), 0, Math.cos(col.angle))) > 0 ? 1 : -1;
    const inner = col.width - 2 * BOARD;
    const arc = this.arcs.get(col.id);

    // Warm light on the back of the niche: the books stay dark and crisp in front of it
    let back: BufferGeometry;
    let frame: BufferGeometry[];
    if (arc) {
      // Round case: the same glow and frame, bent onto its arc
      const { c, r } = arc;
      const phi = Math.atan2(col.center.z - c.z, col.center.x - c.x);
      const out = col.front.dot(new Vector3(Math.cos(phi), 0, Math.sin(phi))) > 0 ? 1 : -1;
      const half = inner / 2 / r;
      const rb = r + out * (col.depth / 2 - SHELF_D + 0.014); // just in front of the closed back
      const rf = r + out * (col.depth / 2 + 0.008);
      back = arcSlab(c.x, c.z, rb - 0.001, rb + 0.001, phi - half, phi + half, y, h - 0.004);
      const post = (a: number) =>
        new BoxGeometry(0.014, h, 0.024)
          .rotateY(-a)
          .translate(c.x + rf * Math.cos(a), y + h / 2, c.z + rf * Math.sin(a));
      frame = [
        arcSlab(c.x, c.z, rf - 0.007, rf + 0.007, phi - half, phi + half, y - BOARD / 2 - 0.012, 0.024),
        arcSlab(c.x, c.z, rf - 0.007, rf + 0.007, phi - half, phi + half, y + h - 0.016, 0.024),
        post(phi - half),
        post(phi + half),
      ];
    } else {
      back = new PlaneGeometry(inner, h - 0.004);
      if (sign < 0) back.rotateY(Math.PI); // face the aisle
      back.translate(0, y + h / 2, sign * 0.014).applyMatrix4(m); // clear of the centre panel: no z-fighting
      const frontZ = sign * (col.depth / 2 + 0.008);
      frame = [
        new BoxGeometry(inner + 0.024, 0.024, 0.014).translate(0, y - BOARD / 2, frontZ),
        new BoxGeometry(inner + 0.024, 0.024, 0.014).translate(0, y + h - 0.004, frontZ),
        new BoxGeometry(0.024, h, 0.014).translate(-inner / 2, y + h / 2, frontZ),
        new BoxGeometry(0.024, h, 0.014).translate(inner / 2, y + h / 2, frontZ),
      ].map((g) => g.applyMatrix4(m));
    }
    // Vivid amber, outside tone mapping, so it reads against the pale maple
    const backMat = new MeshBasicMaterial({
      color: "#ffae3d",
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      toneMapped: false,
    });
    this.highlight.add(new Mesh(back, backMat));
    this.pulse.push({ mat: backMat, base: 0.95 });

    // Gold frame around the opening: two lit strips and two side posts
    const stripMat = new MeshBasicMaterial({ color: "#ffc95e", toneMapped: false });
    for (const g of frame) this.highlight.add(new Mesh(g, stripMat));

    if (!lit) return;
    const target = this.shelfCenter(col, shelf);
    this.spot.position
      .copy(target)
      .addScaledVector(col.front, 1.6)
      .add(new Vector3(0, 0.9, 0));
    this.spot.target.position.copy(target);
    this.spot.intensity = 14;
  }

  private addBeacon(col: Column, strength: number) {
    const grad = document.createElement("canvas");
    grad.width = 2;
    grad.height = 128;
    const g = grad.getContext("2d")!;
    const lg = g.createLinearGradient(0, 0, 0, 128);
    lg.addColorStop(0, "#000"); // alphaMap reads the green channel, not alpha. Top of the beam:
    lg.addColorStop(0.8, "#fff");
    lg.addColorStop(1, "#333"); // soft landing on the case
    g.fillStyle = lg;
    g.fillRect(0, 0, 2, 128);
    const beamMat = new MeshBasicMaterial({
      color: GOLD,
      alphaMap: new CanvasTexture(grad),
      transparent: true,
      opacity: strength,
      blending: AdditiveBlending,
      depthWrite: false,
      side: DoubleSide,
    });
    const beam = new Mesh(new CylinderGeometry(0.34, 0.12, 5, 24, 1, true), beamMat);
    beam.position
      .copy(col.center)
      .addScaledVector(col.front, col.depth / 4)
      .setY(col.height + 2.5);
    this.highlight.add(beam);
    this.pulse.push({ mat: beamMat, base: strength });

    const ring = new Mesh(
      new RingGeometry(0.85, 1, 64),
      new MeshBasicMaterial({
        color: GOLD,
        transparent: true,
        opacity: 0.6,
        depthWrite: false,
        blending: AdditiveBlending,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(col.center.x, 0.02, col.center.z);
    ring.userData.base = Math.max(col.width, col.depth) * 0.75;
    this.highlight.add(ring);
    this.rings.push(ring);
  }

  private addLabel(col: Column, text: string) {
    const el = document.createElement("div");
    el.className = "scene-label";
    el.textContent = text;
    const obj = new CSS2DObject(el);
    obj.position.set(col.center.x, col.height + 0.35, col.center.z);
    this.highlight.add(obj);
  }

  // ---------------------------------------------------------------- loop

  private bindPicking() {
    const el = this.renderer.domElement;
    const ray = new Raycaster();
    let down: { x: number; y: number } | null = null;
    el.addEventListener("pointerdown", (e) => (down = { x: e.clientX, y: e.clientY }));
    el.addEventListener("pointerup", (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
      const r = el.getBoundingClientRect();
      const ndc = new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, this.camera);
      const hit = ray.intersectObject(this.hitMesh)[0];
      const col = hit?.instanceId != null ? (this.hitOrder[hit.instanceId] ?? null) : null;
      this.onColumnClick?.(col, { x: e.clientX - r.left, y: e.clientY - r.top });
    });

    // Zoom: scale camera and orbit point about a point on the pointer's ray, so that point stays exactly
    // under the pointer. Shelves are zoomed onto directly; over the floor or the backdrop the point is held at
    // shelf height, so zooming in goes towards the books instead of diving into the planks.
    const pos = new Vector3();
    const tgt = new Vector3();
    const SHELF_Y = 1.1;
    const shelfPlane = new Plane(new Vector3(0, 1, 0), -SHELF_Y);
    const zoomAt = (x: number, y: number, f: number) => {
      const r = el.getBoundingClientRect();
      ray.setFromCamera(new Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), this.camera);
      const shelf = ray.intersectObject(this.hitMesh)[0];
      const p =
        shelf?.point ??
        ray.ray.intersectPlane(shelfPlane, new Vector3()) ??
        ray.ray.at(this.camera.position.distanceTo(this.controls.getTarget(tgt)), new Vector3());
      this.controls.getPosition(pos, true);
      this.controls.getTarget(tgt, true);
      const d = pos.distanceTo(p);
      // Clamp the step instead of dropping it, so the last turn always lands on the limit
      const k = Math.min(Math.max(f, 0.5 / d), this.controls.maxDistance / Math.max(d, 1e-3));
      if (Math.abs(k - 1) < 1e-4) return;
      pos.sub(p).multiplyScalar(k).add(p);
      tgt.sub(p).multiplyScalar(k).add(p);
      if (pos.y < 0.2) return;
      if (pos.distanceTo(tgt) < 0.4) tgt.sub(pos).setLength(0.4).add(pos); // keep an orbit radius
      this.flyToken++; // a zoom takes over from any flight in progress
      this.controls.smoothTime = 0.2;
      void this.controls.setLookAt(pos.x, pos.y, pos.z, tgt.x, tgt.y, tgt.z, true);
    };
    el.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        zoomAt(e.clientX, e.clientY, Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.06 : 0.0016)));
      },
      { passive: false },
    );
    // Pinch: zoom about the midpoint of the two fingers by the change in their spread
    const touches = new Map<number, { x: number; y: number }>();
    let spread = 0;
    const pinch = () => {
      const [a, b] = [...touches.values()];
      return a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) } : null;
    };
    el.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "touch") return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      spread = pinch()?.d ?? 0;
    });
    el.addEventListener("pointermove", (e) => {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const m = pinch();
      if (!m || !spread || !m.d) return;
      zoomAt(m.x, m.y, spread / m.d);
      spread = m.d;
    });
    const lift = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      spread = pinch()?.d ?? 0;
    };
    el.addEventListener("pointerup", lift);
    el.addEventListener("pointercancel", lift);
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.size = { w, h };
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.updateProjection();
  }

  private updateProjection() {
    const { w, h } = this.size;
    const { right, bottom } = this.insets;
    // A virtual frame wider/taller than the canvas, cropped so its centre is the visible area's centre.
    const fw = w + right;
    const fh = h + bottom;
    this.camera.fov = (2 * Math.atan(Math.tan((BASE_FOV * Math.PI) / 360) * (fh / h)) * 180) / Math.PI;
    this.camera.aspect = fw / fh;
    if (right || bottom) this.camera.setViewOffset(fw, fh, right, bottom, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    this.needsRender = true;
  }

  private tick() {
    if (this.disposed) return;
    this.timer.update();
    const dt = this.timer.getDelta();
    const moved = this.controls.update(dt);
    const t = this.timer.getElapsed();
    // Pulse for a few seconds after arriving, then hold still so rendering can stop
    const settling = this.pulse.length > 0 && t - this.focusedAt < PULSE_SECONDS && !prefersReducedMotion();
    if (settling) {
      for (const p of this.pulse) p.mat.opacity = p.base * (0.8 + 0.2 * Math.sin((t - this.focusedAt) * 3));
      for (const ring of this.rings) {
        const k = ((t - this.focusedAt) * 0.6) % 1;
        const s = ring.userData.base * (0.6 + k * 1.2);
        ring.scale.set(s, s, s);
        (ring.material as MeshBasicMaterial).opacity = 0.7 * (1 - k);
      }
    } else if (this.pulse.length && this.pulse[0]!.mat.opacity !== this.pulse[0]!.base) {
      for (const p of this.pulse) p.mat.opacity = p.base;
      for (const ring of this.rings) {
        ring.scale.setScalar(ring.userData.base);
        (ring.material as MeshBasicMaterial).opacity = 0.35;
      }
      this.needsRender = true;
    }
    const animating = settling;
    if (moved || animating || this.needsRender) {
      this.renderer.render(this.scene, this.camera);
      this.labels.render(this.scene, this.camera);
      this.needsRender = false;
    }
  }

  dispose() {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this.controls.dispose();
    this.renderer.dispose();
  }
}
