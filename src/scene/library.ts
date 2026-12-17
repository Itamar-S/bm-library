// The 3D library: built from the floor plan, lit like a reading room, and able to fly to a shelf.
//
// World axes: x = SVG x, z = SVG y, y = up. Shelf 1 is the top shelf.

import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  Box3,
  BoxGeometry,
  ExtrudeGeometry,
  CircleGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  Group,
  HemisphereLight,
  InstancedMesh,
  type Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Quaternion,
  RingGeometry,
  Scene,
  SpotLight,
  SRGBColorSpace,
  Timer,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { findPath } from "./geometry";
import { buildRoom, arcSlab, floorShape, footprint } from "./model/build";
import {
  layout,
  outline,
  inside,
  WIDTH,
  LENGTH,
  CEILING,
  BOARD,
  DEPTH,
  entrance,
  shelfBottom,
  type Column,
} from "./model/room";
import { BASE_FOV, canStand, halfTan, labelSpot, type Ground, type NavMode, shutOff } from "./nav-math";
import { Navigation, roomSolids } from "./navigation";
import { MotionResolution } from "./resolution";
import { backdropTexture, canvas, roomTextures } from "./textures";

const GOLD = new Color("#f2c46b");
const PULSE_SECONDS = 4.5;
/** The layer the depth pre-pass draws: every solid, unmoving mesh is on it as well as on layer 0. */
const SOLID_LAYER = 1;
/** Camera height under which the pre-pass pays for itself. */
const PREPASS_BELOW = 6;
/** Seconds the camera must hold still before the sharp frame: a pause mid-gesture stays soft. */
const SHARPEN_AFTER = 0.12;
/** Pixels from the top of the canvas to the foot of the label, clear of what the page shows there. */
const LABEL_LOW = 92;

interface FocusHit {
  col: string;
  shelf: number;
}

const prefersReducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function webglAvailable(): boolean {
  try {
    return !!document.createElement("canvas").getContext("webgl2");
  } catch {
    return false;
  }
}

/** The north end of the light on a case: its top on the plan. */
const lightTop = (col: Column) => col.center.clone().add(new Vector3(0, 0, -col.width * 0.8));

export class LibraryScene {
  readonly columns = new Map<string, Column>();
  /** A tap on a case (null: on nothing, or the view is about to move), and where on the canvas. */
  onColumnClick: ((col: { id: string } | null, at: { x: number; y: number }) => void) | null = null;
  onMode: ((mode: NavMode) => void) | null = null;
  /** The column the view rests by while exploring. */
  onWhere: ((col: { id: string } | null) => void) | null = null;
  /** The browser took the graphics card away, as it does to background tabs, or the room is drawn again. */
  onLost: ((lost: boolean) => void) | null = null;

  private renderer: WebGLRenderer;
  private labels: CSS2DRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(BASE_FOV, 1, 0.05, 400);
  private nav!: Navigation<Column>;
  private timer = new Timer();
  private floorBox = new Box3();
  private ceiling = new Group();
  private highlight = new Group();
  /** What the plan shows of a search: the found cases (their tops hide the lit shelves), the way and the entrance. */
  private found = new Group();
  private foundCols: Column[] = [];
  /** Height of the first shelf found. */
  private foundY = 0;
  /** The way from the entrance to the first found case, corner by corner. */
  private way: Vector3[] = [];
  private dots: InstancedMesh | null = null;
  private label: CSS2DObject | null = null;
  private entranceTag: CSS2DObject | null = null;
  private labelPlaced = false;
  /** Height of the label where there is room: above the case. */
  private labelTop = 0;
  /** Where the label and the entrance were on the screen a frame ago. */
  private lastEnds = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ];
  private insets = { right: 0, bottom: 0 };
  private hitMesh!: InstancedMesh;
  private hitOrder: Column[] = [];
  private pulse: { mat: MeshBasicMaterial; base: number }[] = [];
  private rings: Mesh[] = [];
  /** Lit only while a shelf is found. Always in the scene: adding a light later recompiles every shader. */
  private spot = new SpotLight("#ffd9a0", 0, 4.5, Math.PI / 7, 0.6, 1.2);
  private focusedAt = 0;
  private entrance: { at: Vector3; dir: Vector3 } | null = null;
  /** The floor one can walk on, for the camera and for the way to a shelf alike. */
  private ground: Ground = { outline, solids: [] };
  private walk: { blocked: Uint8Array; cols: number; rows: number } | null = null;
  private unreachable: Uint8Array | null = null;
  private routeMat = new MeshBasicMaterial({ color: "#ffb84a", toneMapped: false, transparent: true, opacity: 0.6 });
  /** The way on the plan: as wide on the screen from any height, dashes on a dark edge. */
  private wayEdge = new LineMaterial({
    color: "#3a2500",
    linewidth: 3.5,
    depthTest: false,
    transparent: true,
    opacity: 0.35,
  });
  private wayDash = new LineMaterial({
    color: "#ffc044",
    linewidth: 2,
    depthTest: false,
    transparent: true,
    dashed: true,
    toneMapped: false,
  });
  /** The room's opaque meshes, each with the depth-only material that stands in for it in the pre-pass. */
  private solids: { mesh: Mesh; material: Material; depth: Material }[] = [];
  private resolution: MotionResolution;
  /** The part of the canvas, along each side, that the frame is drawn into. */
  private scale = 1;
  private still = 0;
  private coarse = matchMedia("(pointer: coarse)").matches;
  private needsRender = true;
  private lost = false;
  private disposed = false;

  /**
   * The room is built in slices and its shaders compiled off the main thread, so the page (the search box
   * above all) stays responsive until the first frame.
   */
  static async create(container: HTMLElement, shelvesFor: (col: string) => number) {
    const library = new LibraryScene(container);
    await library.init(shelvesFor);
    return library;
  }

  private constructor(private container: HTMLElement) {
    this.renderer = new WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    this.resolution = this.motionResolution();
    this.renderer.setPixelRatio(this.resolution.full);
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.81;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false; // the room never moves: draw shadows once
    container.appendChild(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = "scene-labels";
    container.appendChild(this.labels.domElement);

    this.scene.background = backdropTexture();
    this.scene.environmentIntensity = 0.51;
    this.buildEnvironment();
    this.renderer.domElement.addEventListener("webglcontextlost", this.loseContext);
    this.renderer.domElement.addEventListener("webglcontextrestored", this.restoreContext);
  }

  private buildEnvironment() {
    const pmrem = new PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
  }

  private loseContext = () => {
    this.lost = true;
    this.onLost?.(true);
  };

  // Three restores its renderer, but the generated lighting and cached shadows were GPU-only.
  private restoreContext = async () => {
    this.buildEnvironment();
    await this.compile();
    if (this.renderer.getContext().isContextLost()) return; // lost again meanwhile
    this.lost = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.needsRender = true;
    this.tick();
    this.onLost?.(false);
  };

  private async init(shelvesFor: (col: string) => number) {
    await this.build(shelvesFor);
    this.collectSolids();
    this.scene.add(this.highlight);
    // The page listens on the container: the canvas under it is stretched while the camera moves
    this.nav = new Navigation(
      this.camera,
      this.container,
      { floor: this.floorBox, ground: this.ground, hitMesh: this.hitMesh, cases: this.hitOrder },
      () => (this.needsRender = true),
    );
    this.nav.onTap = (col, at) => this.onColumnClick?.(col, at);
    this.nav.onWhere = (col) => this.onWhere?.(col);
    this.nav.onMode = (mode) => this.onMode?.(mode);
    new ResizeObserver(() => this.resize()).observe(this.container);
    // A window dragged to a screen of another density keeps its size: nothing else reports it
    const watchDensity = () =>
      matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
        "change",
        () => {
          this.resize();
          watchDensity();
        },
        { once: true },
      );
    watchDensity();
    this.resize();
    this.nav.overview(false);
    await this.compile();
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.setAnimationLoop(() => this.tick());
    (window.requestIdleCallback ?? setTimeout)(() => this.warmUp());
  }

  /**
   * The first search used to stutter mid-flight: the glow, beam and route compiled their shaders and the
   * walking grid was laid out as the camera took off. Do all of that once, unseen, while the page is idle.
   */
  private warmUp() {
    const col = this.hitOrder[0];
    if (!col || this.hasFocus || this.disposed) return;
    this.addShelfGlow(col, 1, false);
    this.addBeacon(col, 0);
    this.highlight.add(this.found);
    this.addRoute(col);
    this.renderer.compile(this.highlight, this.camera, this.scene);
    // Three defers shader log queries and uniform lookup until the first draw. Keep those GPU waits here.
    for (const program of this.renderer.info.programs ?? []) program.getUniforms();
    this.clearFocus();
  }

  /** Every shader the room needs, linked by the driver in the background rather than in the first frame. */
  private async compile() {
    const { renderer, scene, camera } = this;
    this.swapSolids(true);
    renderer.compile(scene, camera);
    this.swapSolids(false);
    await renderer.compileAsync(scene, camera);
  }

  // ---------------------------------------------------------------- building

  private async build(shelvesFor: (col: string) => number) {
    const { coarse } = this;
    const aniso = Math.min(coarse ? 4 : 8, this.renderer.capabilities.getMaxAnisotropy());
    const w = WIDTH,
      d = LENGTH;
    this.floorBox.set(new Vector3(-w / 2, 0, -d / 2), new Vector3(w / 2, 2.45, d / 2));

    // Floor
    const texture = roomTextures(aniso, () => (this.needsRender = true));
    const planks = texture("oak", "#978979");
    const detail = texture("oak-detail", "#82bc00", false);
    planks.repeat.set(w / 2.4, d / 2.4);
    detail.repeat.copy(planks.repeat);
    const floorMat = new MeshStandardMaterial({
      map: planks,
      color: "#dfdace",
      bumpMap: detail,
      bumpScale: 0.0015,
      roughnessMap: detail,
      roughness: 0.68,
      metalness: 0,
      envMapIntensity: 0.38,
    });
    const floor = new Mesh(footprint(true), floorMat);
    floor.receiveShadow = true;
    this.scene.add(floor);
    // The model stands on a dark base, like an architect's maquette
    const base = new Mesh(
      new ExtrudeGeometry(floorShape(1, 0.24), { depth: 0.3, bevelEnabled: false }).rotateX(Math.PI / 2),
      new MeshStandardMaterial({ color: "#535963", roughness: 0.8 }),
    );
    base.position.y = -0.02; // top 2 cm under the floor: closer z-fights at overview distance
    base.receiveShadow = true;
    this.scene.add(base);

    const columns = layout(shelvesFor);
    for (const col of columns) this.columns.set(col.id, col);
    const at = new Vector3(entrance.x, 0, entrance.z);
    this.entrance = { at, dir: new Vector3(-1, 0, 0) };
    const contacts: Vector3[] = [];
    this.scene.add(this.ceiling);
    const blocks = await buildRoom(this.scene, this.ceiling, columns, aniso, at, texture, contacts);
    this.ground = { outline, solids: roomSolids(columns, blocks) };
    floorMat.aoMap = this.contactShadows(w, d, contacts);
    this.buildHitBoxes();
    this.buildLights(w, d);
  }

  private placement(col: Column) {
    return new Matrix4().compose(
      col.center,
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), col.angle),
      new Vector3(1, 1, 1),
    );
  }

  /** Walkable floor at 20 cm cells. */
  private walkGrid() {
    if (this.walk) return this.walk;
    const CELL = 0.2;
    const { min, max } = this.floorBox;
    const cols = Math.ceil((max.x - min.x) / CELL);
    const rows = Math.ceil((max.z - min.z) / CELL);
    const blocked = Uint8Array.from({ length: cols * rows }, (_, k) =>
      canStand(this.ground, min.x + ((k % cols) + 0.5) * CELL, min.z + (Math.floor(k / cols) + 0.5) * CELL) ? 0 : 1,
    );
    this.walk = { blocked, cols, rows };
    return this.walk;
  }

  /**
   * The way from the entrance to the aisle in front of the case: amber dots on the floor, and on the plan a
   * dashed line. A straight line where the grid knows no way.
   */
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
    const near = ([i, j]: [number, number], shut = blocked): [number, number] | null => {
      for (let r = 0; r < 12; r++)
        for (let di = -r; di <= r; di++)
          for (let dj = -r; dj <= r; dj++) {
            if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
            const a = i + di;
            const b = j + dj;
            if (a >= 0 && b >= 0 && a < cols && b < rows && !shut[b * cols + a]) return [a, b];
          }
      return null;
    };
    const door = this.entrance.at;
    const start = near(cell(door.clone().addScaledVector(this.entrance.dir, 0.45)));
    // A pocket between a case and the desks has no way in: end at the nearest spot that has one
    // The entrance and furniture stay put between searches.
    const shut = start ? (this.unreachable ??= shutOff(blocked, cols, start)) : blocked;
    const goal = near(cell(col.center.clone().addScaledVector(col.front, col.depth / 2 + 0.5)), shut);
    const path = start && goal && findPath(blocked, cols, rows, start, goal);
    const pts = [
      door.clone(),
      ...(path || []).map(([i, j]) => new Vector3(min.x + (i + 0.5) * CELL, 0, min.z + (j + 0.5) * CELL)),
      col.center.clone().addScaledVector(col.front, col.depth / 2),
    ];
    this.way = pts;
    const line = new LineGeometry().setPositions(pts.flatMap((p) => [p.x, 0.03, p.z]));
    for (const [i, material] of [this.wayEdge, this.wayDash].entries()) {
      const way = new Line2(line, material).computeLineDistances();
      way.renderOrder = 3 + i;
      this.found.add(way);
    }
    const dots: Vector3[] = [];
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1]!;
      const b = pts[k]!;
      const len = a.distanceTo(b);
      for (let t = dots.length ? 0.3 : 0.25; t < len; t += 0.3) dots.push(a.clone().lerp(b, t / len));
    }
    const mesh = new InstancedMesh(new CircleGeometry(0.04, 16).rotateX(-Math.PI / 2), this.routeMat, dots.length);
    const m = new Matrix4();
    dots.forEach((p, k) => mesh.setMatrixAt(k, m.makeTranslation(p.x, 0.016, p.z)));
    this.dots = mesh;
    this.highlight.add(mesh);
  }

  /** Soft dark footprints under cases and tables, baked once into the floor's ambient occlusion. */
  private contactShadows(w: number, d: number, contacts: Vector3[]): CanvasTexture {
    const ppm = Math.min(24, 1024 / Math.max(w, d)); // pixels per metre
    const [c, ctx] = canvas(Math.ceil(w * ppm), Math.ceil(d * ppm));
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
    ctx.shadowColor = "rgba(0,0,0,.65)";
    ctx.shadowBlur = 6;
    for (const t of contacts) {
      ctx.beginPath();
      ctx.arc((t.x + w / 2) * ppm - off, (t.z + d / 2) * ppm, 0.32 * ppm, 0, Math.PI * 2);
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

  /**
   * Inside the room most of what is drawn ends up behind something else, and every hidden pixel still
   * paid for its lighting. Drawing depth alone first lets the GPU throw those pixels away unlit.
   */
  private collectSolids() {
    const depths = new Map<string, Material>();
    this.scene.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      const m = o.material as Material;
      if (!m.visible || m.transparent || m.alphaTest > 0 || !m.depthWrite) return;
      const instanced = o instanceof InstancedMesh;
      const key = `${m.side},${m.polygonOffsetFactor},${instanced}`;
      let depth = depths.get(key);
      if (!depth) {
        // A hair behind the real surface, so the lit pass never loses a depth tie to its own pre-pass
        depth = new MeshBasicMaterial({
          colorWrite: false,
          side: m.side,
          polygonOffset: true,
          polygonOffsetFactor: m.polygonOffsetFactor + 1,
          polygonOffsetUnits: 2,
        });
        depths.set(key, depth);
      }
      o.layers.enable(SOLID_LAYER);
      o.updateMatrix();
      o.matrixAutoUpdate = false; // it never moves: no matrix to rebuild each frame
      this.solids.push({ mesh: o, material: m, depth });
    });
  }

  private buildLights(w: number, d: number) {
    const sky = new HemisphereLight("#f6f9ff", "#dbd2c4", 1.52);
    this.scene.add(sky);
    const sun = new DirectionalLight("#fffaf4", 0.86);
    sun.position.set(-w * 0.22, 26, -d * 0.08);
    sun.castShadow = true;
    const size = this.coarse ? 768 : 1024;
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
    // Lights count in both passes: a pass without them would rebuild every material's light setup
    for (const light of [sky, sun, this.spot]) light.layers.enable(SOLID_LAYER);
  }

  // ---------------------------------------------------------------- camera

  // How the camera moves is in navigation.ts. This is what the page asks of it.

  get mode(): NavMode {
    return this.nav.mode;
  }

  /**
   * Fly to one of the views: each shows the whole library, but for exploring, which starts at the entrance, or
   * at what the map was zoomed in on. While something is found, the plan shows the way to it and exploring
   * faces it.
   */
  show(mode: NavMode, animate = true) {
    if (mode === "explore") {
      // A few steps in from the door, where the room opens up
      this.nav.explore({ x: entrance.x - 1.4, z: entrance.z, turn: Math.PI / 2 }, animate);
      if (this.foundCols.length) this.nav.inspectCase(this.foundCols[0]!, this.foundY, animate);
      return;
    }
    this.nav[mode](animate);
    if (mode === "plan" && this.foundCols.length) this.frameFound();
  }

  /** One zoom step: below 1 in, above 1 out. */
  zoom(k: number) {
    this.nav.zoomBy(k);
  }

  /** A key went down or up. True when it is one that moves the camera. */
  key(code: string, down: boolean) {
    return this.nav.key(code, down);
  }

  releaseKeys() {
    this.nav.releaseKeys();
  }

  /** A case lit up from above. */
  private markColumn(col: Column) {
    const { arc, width, depth, height } = col;
    const half = arc ? width / (2 * arc.r) : 0;
    const g = arc
      ? arcSlab(
          arc.c.x,
          arc.c.z,
          arc.r - depth / 2 - 0.02,
          arc.r + depth / 2 + 0.02,
          arc.phi - half,
          arc.phi + half,
          0,
          height + 0.035,
        )
      : new BoxGeometry(width, height + 0.035, depth + 0.04)
          .translate(0, (height + 0.035) / 2, 0)
          .applyMatrix4(this.placement(col));
    const glow = new Mesh(
      g,
      new MeshBasicMaterial({
        color: "#ffca62",
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        depthTest: false,
        toneMapped: false,
      }),
    );
    glow.renderOrder = 2;
    this.found.add(glow);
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
    for (const col of cols) this.markColumn(col);
    this.highlight.add(this.found);
    this.focusedAt = this.timer.getElapsed();
    this.addRoute(cols[0]!);

    const col = cols[0]!;
    const at = col.center.clone();
    if (cols.length === 1) at.addScaledVector(col.front, col.depth / 2).setY(col.height + 0.025);
    else at.setY(col.height + 0.35);
    this.label = this.addLabel(at, "scene-label", label);
    this.labelTop = at.y;
    this.entranceTag = this.addLabel(this.entrance!.at, "scene-entrance", "כניסה", this.found);
    this.foundCols = cols;
    this.foundY = this.shelfCenter(col, Math.min(Math.max(hits[0]!.shelf, 1), col.shelves)).y;
    this.labelPlaced = false;
    this.frameFound();
    this.needsRender = true;
    return true;
  }

  /** Brings what was found into view. The plan stays a plan, and takes in the entrance and the way. */
  private frameFound() {
    const cols = this.foundCols;
    if (this.mode === "plan") this.nav.planTo([...this.way, ...cols.flatMap((c) => [c.center, lightTop(c)])]);
    else if (cols.length === 1) this.nav.inspectCase(cols[0]!, this.foundY);
    else this.nav.frameGroup(cols);
  }

  private onScreen(v: Vector3) {
    const { width: w, height: h } = this.labels.getSize();
    const p = v.clone().project(this.camera);
    return { x: ((p.x + 1) * w) / 2, y: ((1 - p.y) * h) / 2 };
  }

  /** Up close in an aisle the top of the case is out of sight: the label comes down along it, to the lit shelf at most. */
  private lowerLabel() {
    const { label, labelTop } = this;
    if (!label) return;
    const at = label.position;
    at.y = labelTop;
    if (this.mode !== "explore" || this.foundCols.length > 1) return;
    const below = () => this.onScreen(at).y >= LABEL_LOW;
    if (below()) return;
    let [lo, hi] = [this.foundY, labelTop];
    for (let i = 0; i < 9; i++) {
      at.y = (lo + hi) / 2;
      if (below()) lo = at.y;
      else hi = at.y;
    }
  }

  /** On the plan the label keeps above all that is lit, and off the way and the entrance. */
  private placeLabel() {
    const { label, entranceTag } = this;
    if (!label || !entranceTag) return;
    const boxOf = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
    };
    // The case furthest up the screen: above its light is above all of them
    const at = this.foundCols.map((c) => this.onScreen(lightTop(c))).reduce((a, b) => (b.y < a.y ? b : a));
    const { offsetWidth, offsetHeight } = label.element;
    const spot = labelSpot(
      at,
      { w: offsetWidth, h: offsetHeight },
      10,
      this.way.map((v) => this.onScreen(v)),
      [boxOf(entranceTag.element)],
      this.container.clientWidth - this.insets.right,
    );
    const from = this.onScreen(label.position);
    label.element.style.setProperty("--dx", `${Math.round(spot.x - from.x)}px`);
    label.element.style.setProperty("--dy", `${Math.round(spot.y - from.y)}px`);
    void label.element.offsetWidth; // it appears in its place instead of sliding there
    label.element.classList.add("is-placed");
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
    this.found.clear();
    this.foundCols = [];
    this.way = [];
    this.dots = this.label = this.entranceTag = null;
    this.spot.intensity = 0;
    this.pulse = [];
    this.rings = [];
    this.needsRender = true;
  }

  /** Room the panel or bottom sheet takes over the canvas, so the view centres in what is visible. */
  setInsets(right: number, bottom: number) {
    if (right === this.insets.right && bottom === this.insets.bottom) return;
    this.insets = { right, bottom };
    this.nav.setInsets(right, bottom);
    this.needsRender = true;
  }

  private shelfCenter(col: Column, shelf: number) {
    const y = shelfBottom(col, shelf) + (col.gap - BOARD) / 2;
    return col.center
      .clone()
      .setY(y)
      .addScaledVector(col.front, col.depth / 4);
  }

  // ---------------------------------------------------------------- highlight

  private addShelfGlow(col: Column, shelf: number, lit: boolean) {
    const m = this.placement(col);
    const y = shelfBottom(col, shelf);
    const h = col.gap - BOARD;
    const inner = col.width - 2 * BOARD;
    const arc = col.arc;

    // Warm light on the back of the niche: the books stay dark and crisp in front of it
    let back: BufferGeometry;
    let frame: BufferGeometry[];
    if (arc) {
      // Round case: the same glow and frame, bent onto its arc
      const { c, r, phi, face: out } = arc;
      const half = inner / 2 / r;
      const rb = r + out * (col.depth / 2 - DEPTH + 0.018); // just in front of the closed back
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
      back.translate(0, y + h / 2, -col.depth / 2 + 0.019).applyMatrix4(m); // clear of the centre panel: no z-fighting
      const frontZ = col.depth / 2 + 0.008;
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
    const [grad, g] = canvas(2, 128);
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

  private addLabel(at: Vector3, className: string, text: string, group = this.highlight) {
    const el = document.createElement("div");
    el.className = className;
    el.textContent = text;
    const obj = new CSS2DObject(el);
    obj.position.copy(at);
    group.add(obj);
    return obj;
  }

  // ---------------------------------------------------------------- loop

  /** The pixel ratio of a frame at rest. */
  private fullRatio() {
    return Math.min(devicePixelRatio, this.coarse ? 1.75 : 2);
  }

  /** Phones start a little less sharp in motion, so that the first flight is already smooth. */
  private motionResolution() {
    return new MotionResolution(this.fullRatio(), undefined, this.coarse ? 2 : 0);
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    // Browser zoom and a move to another screen change the pixel ratio under a running page
    const full = this.fullRatio();
    if (full !== this.resolution.full) {
      this.resolution = this.motionResolution();
      this.renderer.setPixelRatio(full);
    }
    this.setScale(1);
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.nav.setViewport(w, h);
    this.needsRender = true;
  }

  private tick() {
    if (this.disposed || this.lost) return;
    this.timer.update();
    const dt = this.timer.getDelta();
    // Behind an open window the room stands still and leaves the time to the window
    const covered = document.querySelector("dialog:modal") !== null;
    const moved = !covered && this.nav.update(dt);
    const t = this.timer.getElapsed();
    // Pulse for a few seconds after arriving, then hold still so rendering can stop
    const settling = !covered && this.pulse.length > 0 && t - this.focusedAt < PULSE_SECONDS && !prefersReducedMotion();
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
    this.sharpness(moved, dt);
    const animating = settling;
    if (moved || animating || this.needsRender) {
      this.draw();
      if (this.label && (moved || this.needsRender)) {
        this.lowerLabel();
        this.labels.render(this.scene, this.camera);
      }
      this.needsRender = false;
    }
    if (this.label && this.mode === "plan") {
      // At rest is when the eye sees no more movement
      const ends = [this.label.position, this.entrance!.at].map((v) => this.onScreen(v));
      const still = ends.every((p, i) => Math.hypot(p.x - this.lastEnds[i]!.x, p.y - this.lastEnds[i]!.y) < 0.2);
      this.lastEnds = ends;
      if (!still) this.labelPlaced = false;
      else if (!this.labelPlaced) {
        this.placeLabel();
        this.labelPlaced = true;
      }
    }
  }

  /** Full sharpness at rest. In motion, as much of it as the device draws in time. */
  private sharpness(moved: boolean, dt: number) {
    const { resolution } = this;
    if (moved) {
      this.still = 0;
      this.setScale(resolution.moved(dt * 1000) / resolution.full);
    } else if ((this.still += dt) > SHARPEN_AFTER) {
      resolution.rest();
      this.setScale(1);
    }
  }

  /**
   * Draw into the bottom left corner of the canvas and stretch that corner over the whole view.
   * The canvas keeps its size: resizing it costs several frames each time, this costs nothing.
   */
  private setScale(scale: number) {
    if (scale === this.scale) return;
    this.scale = scale;
    const { renderer } = this;
    const canvas = renderer.domElement;
    const size = renderer.getSize(new Vector2());
    const ratio = renderer.getPixelRatio();
    const w = Math.round(canvas.width * scale);
    const h = Math.round(canvas.height * scale);
    if (scale === 1) renderer.setViewport(0, 0, size.x, size.y);
    else renderer.setViewport(0, 0, w / ratio, h / ratio);
    renderer.setScissor(0, 0, w / ratio, h / ratio);
    renderer.setScissorTest(scale !== 1);
    canvas.style.transform = scale === 1 ? "" : `scale(${canvas.width / w}, ${canvas.height / h})`;
    this.needsRender = true;
  }

  private swapSolids(depth: boolean) {
    for (const s of this.solids) s.mesh.material = depth ? s.depth : s.material;
  }

  private draw() {
    const { renderer, scene, camera } = this;
    const { x, y, z } = camera.position;
    this.ceiling.visible = this.mode === "explore" && y < CEILING && inside(x, z);
    const plan = this.mode === "plan";
    this.found.visible = plan;
    if (this.dots) this.dots.visible = !plan;
    // Dashes 11 pixels long whatever the height
    const metresPerPixel = (2 * y * halfTan(BASE_FOV)) / camera.zoom / this.labels.getSize().height;
    this.wayDash.dashSize = 8 * metresPerPixel;
    this.wayDash.gapSize = 6 * metresPerPixel;
    // From above little hides anything, and a second pass over the geometry would cost more than it saves
    // At reduced phone resolution the second pass costs more CPU time than the pixels it saves.
    if (camera.position.y < PREPASS_BELOW && (!this.coarse || this.scale === 1)) {
      const background = scene.background;
      scene.background = null;
      camera.layers.set(SOLID_LAYER);
      this.swapSolids(true);
      renderer.render(scene, camera);
      this.swapSolids(false);
      camera.layers.set(0);
      scene.background = background;
      renderer.autoClearDepth = false;
      renderer.render(scene, camera);
      renderer.autoClearDepth = true;
    } else renderer.render(scene, camera);
  }

  dispose() {
    this.disposed = true;
    this.renderer.domElement.removeEventListener("webglcontextlost", this.loseContext);
    this.renderer.domElement.removeEventListener("webglcontextrestored", this.restoreContext);
    this.renderer.setAnimationLoop(null);
    this.nav.dispose();
    this.renderer.dispose();
  }
}
