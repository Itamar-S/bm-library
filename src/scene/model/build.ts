import {
  BoxGeometry,
  Color,
  SphereGeometry,
  Float32BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RingGeometry,
  Shape,
  ShapeGeometry,
  Vector2,
  Vector3,
  type Scene,
  type Group,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { signs, signsTexture, chairBackTexture, uprightTexture, type roomTextures } from "../textures";
import {
  BOARD,
  shelfBottom,
  TOP,
  DEPTH,
  RADIUS,
  SWEEP,
  PANEL,
  WIDTH,
  LENGTH,
  CEILING,
  bay,
  stackX,
  stacks,
  roundHeight,
  islands,
  divider,
  builtIn,
  vents,
  study,
  wallRuns,
  wallDepth,
  endPanel,
  secondExit,
  stripedPanel,
  sockets,
  runs,
  outline,
  inside,
  doors,
  windows,
  chairs,
  carrels,
  copier,
  piers,
  exitPier,
  reception,
  type Column,
} from "./room";
import { buildBooks } from "./books";

// The public floor on the plan, mirrored in z for a face that looks up, pushed outwards by `grow`.
export function floorShape(sign: 1 | -1, grow = 0) {
  const n = outline.length;
  const outward = (i: number) => {
    const [ax, az] = outline[(i + n) % n]!,
      [bx, bz] = outline[(i + 1) % n]!;
    const length = Math.hypot(bx - ax, bz - az);
    return [(bz - az) / length, (ax - bx) / length] as const;
  };
  return new Shape(
    outline.map(([x, z], i) => {
      const [ax, az] = outward(i - 1),
        [bx, bz] = outward(i);
      const mitre = grow / (1 + ax * bx + az * bz);
      return new Vector2(x + (ax + bx) * mitre, sign * (z + (az + bz) * mitre));
    }),
  );
}

// A flat slab of the public floor at y = 0. Its UVs span the whole plan, like a plane of WIDTH by LENGTH.
export function footprint(up: boolean) {
  const sign = up ? -1 : 1;
  const g = new ShapeGeometry(floorShape(sign)),
    uv = g.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / WIDTH + 0.5, uv.getY(i) / LENGTH + 0.5);
  return g.rotateX((sign * Math.PI) / 2);
}

// Bend a subdivided board, preserving its UVs and straight radial ends.
export function arcSlab(
  cx: number,
  cz: number,
  ra: number,
  rb: number,
  from: number,
  until: number,
  y: number,
  h: number,
) {
  const g = new BoxGeometry(1, h, rb - ra, Math.ceil((until - from) / 0.085));
  const p = g.attributes.position!;
  for (let i = 0; i < p.count; i++) {
    const a = from + (0.5 - p.getX(i)) * (until - from);
    const r = (ra + rb) / 2 + p.getZ(i);
    p.setXYZ(i, cx + r * Math.cos(a), y + h / 2 + p.getY(i), cz + r * Math.sin(a));
  }
  g.computeVertexNormals();
  return g;
}

// Inset the two outer rings, leaving a narrow bevel along each edge.
function slab(w: number, h: number, d: number) {
  const g = new BoxGeometry(w, h, d, 1, 3, 1);
  const p = g.attributes.position!;
  const edge = 0.003;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i),
      z = p.getZ(i);
    if (Math.abs(y) > h / 3) p.setXYZ(i, x - Math.sign(x) * edge, y, z - Math.sign(z) * edge);
    else p.setY(i, Math.sign(y) * (h / 2 - edge));
  }
  g.computeVertexNormals();
  return g;
}

// Project the finishes in metres. Fade the inside of each bay toward its back.
function finishPanel(g: BufferGeometry, col?: Column) {
  const p = g.getAttribute("position"),
    n = g.getAttribute("normal"),
    uv = g.getAttribute("uv");
  const shade = [];
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i),
      z = p.getZ(i);
    const horizontal = Math.abs(n.getY(i)) > 0.8;
    const along = Math.abs(n.getX(i)) > 0.7 ? z : x;
    uv.setXY(i, horizontal ? x : along, horizontal ? z : y);
    let light = y < 0.02 ? 0.46 : n.getY(i) < -0.7 ? 0.52 : 1;
    if (col) {
      const { arc, center, front, depth } = col;
      const offset = arc
        ? arc.face * (Math.hypot(x - arc.c.x, z - arc.c.z) - arc.r)
        : (x - center.x) * front.x + (z - center.z) * front.z;
      const inset = depth / 2 - offset;
      light *= 1 - 0.77 * Math.min(1, Math.max(0, inset / DEPTH));
    }
    shade.push(light, light, light);
  }
  g.setAttribute("color", new Float32BufferAttribute(shade, 3));
}

/**
 * Building the room takes a while on a phone. Awaited between pieces, this hands the thread back whenever
 * a slice has run for `budget` ms, so a key typed into the search box is not left waiting.
 */
export function slices(budget = 12) {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < budget) return;
    const { scheduler } = globalThis as { scheduler?: { yield?: () => Promise<void> } };
    if (scheduler?.yield) await scheduler.yield();
    else
      await new Promise((resume) => {
        const { port1, port2 } = new MessageChannel(); // not setTimeout: nested timers wait 4 ms each
        port1.onmessage = resume;
        port2.postMessage(0);
      });
    since = performance.now();
  };
}

export async function buildRoom(
  scene: Scene,
  ceiling: Group,
  columns: Column[],
  aniso: number,
  door: Vector3,
  texture: ReturnType<typeof roomTextures>,
  contacts: Vector3[],
) {
  const niches = new Map<BufferGeometry, Column>();
  const wood: BufferGeometry[] = [],
    back: BufferGeometry[] = [],
    tables: BufferGeometry[] = [],
    cushions: BufferGeometry[] = [],
    trim: BufferGeometry[] = [],
    white: BufferGeometry[] = [],
    dark: BufferGeometry[] = [],
    steel: BufferGeometry[] = [],
    slots: BufferGeometry[] = [],
    fabric: BufferGeometry[] = [],
    accents: BufferGeometry[] = [],
    glazing: BufferGeometry[] = [],
    fittings: BufferGeometry[] = [],
    lamps: BufferGeometry[] = [],
    lights: BufferGeometry[] = [];
  function tint(g: BufferGeometry, hex: string, list = accents) {
    const color = new Color(hex);
    const data = new Float32BufferAttribute(new Float32Array(g.getAttribute("position").count * 3), 3);
    for (let i = 0; i < data.count; i++) data.setXYZ(i, color.r, color.g, color.b);
    list.push(g.setAttribute("color", data));
  }
  function detail(hex: string, w: number, h: number, d: number, x: number, y: number, z: number) {
    tint(new BoxGeometry(w, h, d).translate(x, y, z), hex);
  }
  // Everything printed or lit shares one drawing, so it costs a single draw call.
  const printed: BufferGeometry[] = [];
  function sign(name: keyof typeof signs, w: number, h: number) {
    const g = new PlaneGeometry(w, h),
      uv = g.getAttribute("uv"),
      [x, y, width, height] = signs[name];
    for (let i = 0; i < uv.count; i++) uv.setXY(i, x + uv.getX(i) * width, y + uv.getY(i) * height);
    return g;
  }
  const ink = "#202125",
    graphite = "#505660",
    stripe = "#74777f",
    skirting = "#7d6a5a";
  const obstacles: { c: Vector3; hx: number; hz: number }[] = [];
  const pause = slices();
  function block(x: number, z: number, w: number, d: number) {
    obstacles.push({ c: new Vector3(x, 0, z), hx: w / 2, hz: d / 2 });
  }
  function box(list: BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) {
    const g = h === 0.04 && d > 0.2 ? slab(w, h, d) : new BoxGeometry(w, h, d);
    list.push(g.rotateY(yaw).translate(x, y, z));
  }
  for (const col of columns) {
    const { width: w, depth: d, height, center, angle, arc, base } = col;
    const frame = col.steel ? steel : wood;
    const inner = w - 2 * BOARD;
    const H = height - TOP;
    function board(list: BufferGeometry[], sx: number, sy: number, sz: number, x: number, y: number, z: number) {
      if (arc) {
        const a = arc.phi - (arc.face * x) / arc.r,
          half = sx / (2 * arc.r),
          r = arc.r + arc.face * z;
        list.push(arcSlab(arc.c.x, arc.c.z, r - sz / 2, r + sz / 2, a - half, a + half, y - sy / 2, sy));
      } else {
        const shelf = list === frame && (sy === BOARD || sy === TOP);
        const g = shelf ? slab(sx, sy, sz) : new BoxGeometry(sx, sy, sz);
        list.push(g.translate(x, y, z).rotateY(angle).translate(center.x, 0, center.z));
      }
      if ((list === frame || list === back) && sy !== TOP) niches.set(list.at(-1)!, col);
    }
    for (const sign of [-1, 1]) {
      const x = (sign * (w - BOARD)) / 2;
      if (col.steel) {
        board(frame, BOARD, H, d - 0.04, x, H / 2, -0.018);
        board(slots, BOARD, H, 0.036, x, H / 2, d / 2 - 0.018);
      } else board(frame, BOARD, H, d, x, H / 2, 0);
    }
    if (!arc) board(frame, w, TOP, d, 0, height - TOP / 2, 0);
    if (height === builtIn) board(wood, w, CEILING - height, d, 0, (height + CEILING) / 2, 0);
    board(base > 0.2 ? wood : trim, inner, base, d - 0.036, 0, base / 2, 0);
    if (base > 0.2) {
      board(wood, inner, base - 0.08, 0.02, 0, base / 2 + 0.02, d / 2 - 0.01);
      board(trim, 0.006, base - 0.08, 0.004, 0, base / 2 + 0.02, d / 2 + 0.002);
    }
    const rear = -d / 2;
    const brace = /^[h-s]2$/.test(col.id);
    if (brace) {
      const span = H - base - 0.02;
      for (const sign of [-1, 1])
        trim.push(
          new BoxGeometry(0.028, Math.hypot(inner - 0.02, span), 0.005)
            .rotateZ(sign * Math.atan2(inner - 0.02, span))
            .translate(0, (H + base) / 2, rear + sign * 0.003)
            .rotateY(angle)
            .translate(center.x, 0, center.z),
        );
    } else if (!/^[h-s]/.test(col.id))
      board(col.steel ? steel : back, inner, H - base, 0.014, 0, (base + H) / 2, rear + 0.007);
    for (let shelf = 1; shelf <= col.shelves; shelf++) {
      const y = shelfBottom(col, shelf) - BOARD / 2;

      board(frame, inner, BOARD, DEPTH - 0.026, 0, y, 0.006);
      if (col.steel) board(steel, inner, 0.009, 0.012, 0, y - BOARD / 2, d / 2 - 0.014);
    }
    await pause();
  }
  // One solid post between the two squared-off ends of each angled run.
  const byId = new Map(columns.map((c) => [c.id, c]));
  function corner(id: string, s: number, t: number) {
    const col = byId.get(id)!;
    return new Vector3((s * col.width) / 2, 0, (t * col.depth) / 2)
      .applyAxisAngle(new Vector3(0, 1, 0), col.angle)
      .add(col.center);
  }
  function panel(points: { x: number; z: number }[]) {
    const shape = new Shape();
    points.forEach(({ x, z }, i) => (i ? shape.lineTo(x, z) : shape.moveTo(x, z)));
    wood.push(
      new ExtrudeGeometry(shape, { depth: CEILING, bevelEnabled: false }).rotateX(Math.PI / 2).translate(0, CEILING, 0),
    );
  }
  function joint(a: string, b: string) {
    panel([corner(a, 1, 1), corner(b, -1, 1), corner(b, -1, -1), corner(a, 1, -1)]);
  }
  // Scribe the backs of both angled built-ins to the plaster.
  panel([
    corner("a11", -1, -1),
    corner("a12", 1, -1),
    corner("a13", -1, -1),
    corner("a14", 1, -1),
    corner("a15", -1, -1),
    corner("a15", 1, -1),
    { x: -6.49, z: -17.398 },
    { x: -6.49, z: -15.62 },
    { x: divider - 0.23, z: -13.62 },
    { x: divider - 0.23, z: -9.57 },
    { x: divider - 0.17, z: -9.57 },
    { x: divider - 0.17, z: -9.05 },
  ]);
  panel([
    corner("z4", 1, -1),
    corner("z6", -1, -1),
    corner("z1", 1, -1),
    corner("z3", -1, -1),
    { x: 3.57, z: 10.38 },
    { x: 1.35, z: 13.23 },
    { x: -1.9, z: 13.23 },
  ]);
  joint("a12", "a13");
  joint("a14", "a15");
  joint("z1", "z6");
  for (const id of ["z3", "z4"]) {
    const col = byId.get(id)!;
    const sign = id === "z3" ? -1 : 1;
    for (const y of [0.31, 0.45])
      trim.push(
        new BoxGeometry(0.005, 0.047, DEPTH)
          .translate(sign * (col.width / 2 + 0.0025), y, 0)
          .rotateY(col.angle)
          .translate(col.center.x, 0, col.center.z),
      );
  }
  const bands = [0.26, 0.4, 0.54];
  for (const z of stacks) {
    const single = z === stacks.at(-1),
      depth = single ? DEPTH : 2 * DEPTH;
    const mid = z + (single ? DEPTH / 2 : 0);
    for (const s of [-1, 1]) {
      const edge = stackX(z) + s * (1.5 * bay + endPanel / 2);
      box(wood, endPanel, 2.15, single ? depth : depth + 0.02, edge, 1.075, mid);
      if (s === 1) continue; // against the wall
      for (const y of [...bands, 1.92]) box(trim, 0.005, 0.047, depth - 0.03, edge + s * 0.0175, y, mid);
    }
  }
  // One panel closes the shelves and the wall behind them, so both stop on the same line.
  const runBack = divider - 0.23 - wallDepth / 2,
    runFront = divider + DEPTH / 2;
  for (const [lo, hi] of runs)
    for (const z of [lo - 0.01, hi + 0.01])
      box(wood, runFront - runBack, CEILING, 0.02, (runFront + runBack) / 2, CEILING / 2, z);
  for (const c of islands)
    for (const mid of [Math.PI / 2, (3 * Math.PI) / 2]) {
      const H = roundHeight - TOP;
      const sector = (r: number, d: number, a: number, half: number, y: number, h: number) =>
        arcSlab(c.x, c.z, r - d / 2, r + d / 2, a - half, a + half, y, h);
      trim.push(sector(RADIUS, 2 * DEPTH + 0.06, mid, SWEEP + 0.014, H, TOP));
      trim.push(sector(RADIUS, 2 * DEPTH + 0.04, mid, SWEEP + 0.012, roundHeight, 0.014));
      wood.push(sector(RADIUS, 2 * DEPTH, mid, PANEL, 0, H));
      box(
        white,
        0.54,
        CEILING - roundHeight - 0.014,
        0.54,
        c.x,
        (CEILING + roundHeight + 0.014) / 2,
        c.z + RADIUS * Math.sin(mid),
      );
      for (const s of [-1, 1]) {
        const end = mid + s * (SWEEP + 0.005);
        wood.push(sector(RADIUS, 2 * DEPTH, end, 0.005, 0, H));
        for (const y of bands) {
          trim.push(sector(RADIUS + s * (DEPTH + 0.003), 0.006, mid, PANEL, y, 0.045));
          trim.push(sector(RADIUS, 2 * DEPTH, end + s * 0.006, 0.001, y, 0.045));
        }
      }
    }
  // Inward-only finishes disappear from the cutaway above and outside the room.
  function face(list: BufferGeometry[], w: number, h: number, x: number, y: number, z: number, yaw: number) {
    list.push(new PlaneGeometry(w, h).rotateY(yaw).translate(x, y, z));
  }
  const X = WIDTH / 2,
    Z = LENGTH / 2;
  // Use the slab's offset polygon for both the plaster and the cap, including the bevelled corners.
  const cap = floorShape(-1, wallDepth);
  cap.holes.push(floorShape(-1));
  tint(new ShapeGeometry(cap).rotateX(-Math.PI / 2).translate(0, CEILING, 0), "#e5e2da");
  const rim = floorShape(1, wallDepth).getPoints();
  for (const [i, a] of rim.entries()) {
    const b = rim[(i + 1) % rim.length]!;
    const yaw = Math.atan2(b.y - a.y, a.x - b.x);
    const strip = (bottom: number, top: number, color: string) =>
      tint(
        new PlaneGeometry(a.distanceTo(b), top - bottom)
          .rotateY(yaw)
          .translate((a.x + b.x) / 2, (bottom + top) / 2, (a.y + b.y) / 2),
        color,
      );
    strip(-0.02, 0.13, "#535963");
    strip(0.13, CEILING - 0.065, "#d6d2ca");
    strip(CEILING - 0.065, CEILING, "#edeae2");
  }
  for (const { x, z, width, yaw, outer } of wallRuns) {
    if (outer) {
      // Soft pools under the downlights, baked into the wall vertices.
      const wall = new PlaneGeometry(width, CEILING, Math.ceil(width / 0.45), 4)
        .rotateY(yaw)
        .translate(x, CEILING / 2, z);
      const pos = wall.getAttribute("position");
      const shades = [];
      for (let i = 0; i < pos.count; i++) {
        const u = Math.abs(Math.cos(yaw)) > 0.7 ? pos.getX(i) + X : pos.getZ(i) + Z - 0.6;
        const falloff = Math.max(0, 1 - Math.abs(pos.getY(i) - 2.4) / 1.4);
        const brightness = 0.7 + falloff * (0.22 + 0.14 * Math.cos(((u - 0.9) * Math.PI) / 1.2));
        shades.push(brightness, brightness, brightness);
      }
      wall.setAttribute("color", new Float32BufferAttribute(shades, 3));
      white.push(wall);
    } else box(white, width, CEILING, wallDepth, x, CEILING / 2, z, yaw);
    for (const side of outer ? [1] : [-1, 1]) {
      const inset = side * (outer ? 0.009 : 0.069);
      tint(
        new PlaneGeometry(width + (outer ? 0.018 : 0), 0.095) // long enough to meet round an outside corner
          .rotateY(yaw + (side < 0 ? Math.PI : 0))
          .translate(x + inset * Math.sin(yaw), 0.0475, z + inset * Math.cos(yaw)),
        skirting,
      );
    }
    // Square walls inside the bounding box keep the camera out of the rooms cut from the plan.
    const along = Math.abs(Math.cos(yaw)),
      across = Math.abs(Math.sin(yaw));
    if (along * across < 1e-6 && Math.abs(x) < X && Math.abs(z) < Z)
      block(x, z, along * width + 0.12, across * width + 0.12);
  }
  for (const { x, z, width, yaw, hinge, glass } of doors) {
    face(white, width, CEILING - 2.23, x, (CEILING + 2.23) / 2, z, yaw);
    if (x === door.x && z === door.z) continue;
    if (x === secondExit.x && z === secondExit.z) {
      // Laid out as seen from the room, then turned onto its wall.
      const ivory = "#ddd5be";
      const place = (g: BufferGeometry) => g.rotateY(yaw).translate(x, 0, z);
      const part = (color: string, w: number, h: number, d: number, u: number, y: number, out: number) =>
        tint(place(new BoxGeometry(w, h, d).translate(u, y, out)), color);
      const glass = width - 0.18;
      part(ivory, width, 2.23, 0.08, 0, 1.115, 0);
      printed.push(place(sign("yard", glass, 2.02).translate(0, 1.085, 0.06)));
      for (let i = 1; i < 5; i++) part(ivory, glass, 0.074, 0.04, 0, 0.075 + i * 0.404, 0.065);
      for (const side of [-1, 1]) part(ivory, 0.055, 2.23, 0.065, side * (width / 2 - 0.027), 1.115, 0.06);
      part(ink, 0.039, 0.144, 0.036, 0.476, 1.04, 0.068);
      part(ink, 0.147, 0.024, 0.04, 0.425, 1.09, 0.102);
      part(ink, 0.18, 0.055, 0.075, -0.36, 2.137, 0.085);
      tint(place(new BoxGeometry(0.31, 0.015, 0.022).rotateY(0.58).translate(-0.41, 2.172, 0.164)), ink);
      // Call point and light switch on the wall to the right.
      part("#b0322b", 0.116, 0.126, 0.056, 0.79, 1.64, 0.028);
      part(ivory, 0.072, 0.045, 0.012, 0.79, 1.64, 0.06);
      part(ivory, 0.098, 0.088, 0.024, 0.79, 1.12, 0.012);
      part("#c4bca8", 0.05, 0.056, 0.013, 0.79, 1.12, 0.03);
      printed.push(place(sign("exit", 0.51, 0.2).translate(0, 2.39, 0.05)));
      block(x, z, 0.08, width);
      continue;
    }
    box(wood, width, 2.23, 0.08, x, 1.115, z, yaw);
    block(x, z, Math.abs(Math.cos(yaw)) * width + 0.08, Math.abs(Math.sin(yaw)) * width + 0.08);
    if (glass) {
      box(trim, width - 0.1, 1.99, 0.09, x, 1.1, z, yaw);
      box(dark, width - 0.18, 1.84, 0.1, x, 1.1, z, yaw);
      for (const y of [0.65, 1.26, 1.87]) box(steel, width - 0.1, 0.04, 0.11, x, y, z, yaw);
    }
    const offset = -hinge * (width / 2 - 0.14);
    box(trim, 0.16, 0.035, 0.16, x + offset * Math.cos(yaw), 1, z - offset * Math.sin(yaw), yaw);
  }
  for (const { x, z } of piers) {
    box(white, 0.54, CEILING, 0.54, x, CEILING / 2, z);
    contacts.push(new Vector3(x, 0, z));
    detail(skirting, 0.555, 0.095, 0.555, x, 0.0475, z);
    block(x, z, 0.54, 0.54);
  }
  {
    const { x, z, width } = stripedPanel;
    box(wood, 0.03, CEILING, width - 0.04, x - 0.015, CEILING / 2, z - 0.02);
    for (const y of [0.26, 0.4, 0.54]) box(trim, 0.005, 0.047, width - 0.04, x - 0.0325, y, z - 0.02);
  }
  for (const { x, y, z, yaw } of sockets)
    for (const side of [-0.07, 0.07])
      tint(new BoxGeometry(0.11, 0.085, 0.016).translate(side, y, 0.008).rotateY(yaw).translate(x, 0, z), "#dedbd2");
  const tiles = texture("ceiling", "#b7b3ad");
  tiles.repeat.set(WIDTH / 4.8, LENGTH / 4.8);
  ceiling.add(
    new Mesh(
      footprint(false).translate(0, CEILING, 0),
      new MeshBasicMaterial({ map: tiles, color: "#c5c4c1", toneMapped: false }),
    ),
  );
  const fitting = (g: BufferGeometry, color = "#818794") => tint(g, color, fittings);
  function down(w: number, d: number, x: number, y: number, z: number) {
    return new PlaneGeometry(w, d).rotateX(Math.PI / 2).translate(x, y, z);
  }
  // Follow the four light centres in each 4.8 m repeat. The image runs opposite +Z.
  for (let x = -X + 0.9; x < X; x += 2.4)
    for (let z = -Z + 1.5; z < Z; z += 2.4) {
      if (![-0.33, 0.33].every((dx) => [-0.33, 0.33].every((dz) => inside(x + dx, z + dz)))) continue;
      lamps.push(down(0.66, 0.66, x, CEILING - 0.008, z));
      if (inside(x + 0.56, z + 0.56) && inside(x + 0.64, z + 0.64)) {
        fitting(new RingGeometry(0.012, 0.036, 8).rotateX(Math.PI / 2).translate(x + 0.6, CEILING - 0.012, z + 0.6));
        fitting(down(0.026, 0.026, x + 0.6, CEILING - 0.035, z + 0.6), "#202125");
      }
    }
  for (const [x, z] of [
    [7.5, -11.4],
    [7.5, -6.6],
    [7.5, 3],
    [5.1, 3],
    [-1.5, -13.8],
  ] as const) {
    fitting(down(0.92, 0.92, x, 3.064, z), "#efeee9");
    fitting(down(0.82, 0.82, x, 3.06, z), graphite);
    fitting(down(0.75, 0.75, x, 3.056, z), "#efeee9");
    for (let i = -8; i <= 8; i++) fitting(down(0.6, 0.021, x, 3.052, z + i * 0.034), "#747472");
  }
  for (const [x, z, w, d] of [
    [0.07, -14.75, 9.94, 0.84],
    [5.75, -9.385, 1.42, 11.57],
    [5.85, 9.065, 3.2, 2.63],
  ] as const) {
    fitting(down(w, d, x, 2.84, z), "#eae7de");
    for (const side of [-1, 1]) {
      face(fittings, w, 0.26, x, 2.97, z + (side * d) / 2, side === 1 ? 0 : Math.PI);
      face(fittings, d, 0.26, x + (side * w) / 2, 2.97, z, (side * Math.PI) / 2);
    }
    const count = Math.ceil(Math.max(w, d) / 2);
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count - 0.5;
      lamps.push(down(0.65, 0.65, x + (w > d ? t * w : 0), 2.83, z + (d > w ? t * d : 0)));
    }
  }
  for (const c of islands) {
    fitting(new RingGeometry(2.92, 3.1, 64).rotateX(Math.PI / 2).translate(c.x, 3.06, c.z));
    for (let i = 0; i < 10; i++) {
      const a = (i * Math.PI) / 5;
      fitting(
        new PlaneGeometry(2.42, 0.2)
          .rotateX(Math.PI / 2)
          .translate(1.71, 3.055, 0)
          .rotateY(a)
          .translate(c.x, 0, c.z),
      );
    }
    for (const r of [0.37, 0.49]) {
      const y = 2.39 + r * 0.8;
      lights.push(
        new RingGeometry(r - 0.045, r, 40).rotateX(Math.PI / 2).translate(c.x, y, c.z),
        new CylinderGeometry(r, r, 0.055, 40, 1, true).translate(c.x, y + 0.0275, c.z),
      );
    }
  }
  for (const { x, z, yaw, width, tall } of windows) {
    if (tall) {
      const place = (g: BufferGeometry) => g.rotateY(yaw).translate(x, 0, z);
      const bar = (list: BufferGeometry[], w: number, h: number, d: number, u: number, y: number, out: number) =>
        list.push(place(new BoxGeometry(w, h, d).translate(u, y, out)));
      for (const [y, h] of [
        [1.57, 1.1],
        [0.71, 0.36],
      ] as const) {
        const pane = new PlaneGeometry(width - 0.14, h).translate(0, y, 0.03),
          uv = pane.getAttribute("uv");
        // A narrow slice of the same view, bars and all.
        for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.62 + uv.getX(i) * 0.24, (uv.getY(i) * h) / 1.1);
        glazing.push(place(pane));
      }
      for (const side of [-1, 1]) bar(steel, 0.08, 1.7, 0.06, side * (width / 2 - 0.04), 1.35, 0.03);
      for (const [y, h] of [
        [2.16, 0.08],
        [0.955, 0.13],
        [0.515, 0.04],
      ] as const)
        bar(steel, width, h, 0.07, 0, y, 0.035);
      bar(dark, 0.022, 0.15, 0.04, width / 2 - 0.05, 1.5, 0.08);
      continue;
    }
    // The lobby window looks into another room, every other one into the yard.
    const internal = yaw === Math.PI;
    const pane = (list: BufferGeometry[], w: number, h: number, along: number, inset: number) =>
      face(
        list,
        w,
        h,
        x + along * Math.cos(yaw) + inset * Math.sin(yaw),
        internal ? 1.55 : 2,
        z - along * Math.sin(yaw) + inset * Math.cos(yaw),
        yaw,
      );
    pane(steel, width, internal ? 1.12 : 1.02, 0, 0.072);
    if (internal) {
      pane(dark, width - 0.1, 1, 0, 0.08);
      pane(white, 0.043, 1, 0, 0.09);
    } else {
      // The security bars are in the photograph, behind the sliding sash.
      pane(glazing, width - 0.14, 0.87, 0, 0.082);
      pane(steel, 0.052, 0.9, 0, 0.098);
      for (const sign of [-1, 1])
        face(steel, width, 0.03, x + 0.1 * Math.sin(yaw), 2 + sign * 0.44, z + 0.1 * Math.cos(yaw), yaw);
    }
  }
  face(wood, 1.64, 2.23, door.x - 0.025, 1.115, door.z, -Math.PI / 2);
  // Frame the glazed leaf and fixed sidelight separately.
  for (const z of [-0.79, 0.79]) box(wood, 0.095, 2.23, 0.06, door.x - 0.075, 1.115, door.z + z);
  box(wood, 0.095, 0.07, 1.52, door.x - 0.075, 2.195, door.z);
  function photo(name: string, w: number, h: number, x: number, y: number, z: number) {
    scene.add(
      new Mesh(
        new PlaneGeometry(w, h).rotateY(-Math.PI / 2).translate(x, y, z),
        new MeshBasicMaterial({ map: texture(name, "#c1cecf"), toneMapped: false }),
      ),
    );
  }
  photo("landing", 0.88, 1.93, door.x - 0.045, 1.1, door.z - 0.25);
  photo("stairs", 0.35, 1.93, door.x - 0.045, 1.1, door.z + 0.515);
  box(wood, 0.075, 2.12, 0.13, door.x - 0.075, 1.095, door.z + 0.265);
  box(trim, 0.07, 0.17, 0.034, door.x - 0.14, 1.03, door.z + 0.235);
  box(trim, 0.04, 0.027, 0.16, door.x - 0.19, 1.08, door.z + 0.18);
  printed.push(
    sign("exit", 0.51, 0.2)
      .rotateY(-Math.PI / 2)
      .translate(door.x - 0.13, 2.43, door.z),
  );
  const px = exitPier.x - 0.28,
    pz = exitPier.z;
  photo("plaque", 0.39, 0.55, px, 1.7, pz);
  const board = door.x - 1.24;
  box(wood, 1.24, 0.72, 0.045, board, 1.56, 10.355);
  printed.push(sign("board", 1.14, 0.62).rotateY(Math.PI).translate(board, 1.56, 10.329));
  // The lost and found box in the photograph: a white carton against the door wall beside the frame, open at
  // the top, its brown lid standing up behind with a paper note. Its walls meet without overlapping, and what
  // was left behind lies inside: two books, a water bottle and a pencil case.
  const T = 0.012,
    BH = 0.3,
    BD = 0.32,
    BW = 0.42;
  const bx = door.x - 0.035 - BD / 2,
    bz = 10.15,
    paper = "#ecebe6";
  for (const side of [-1, 1]) {
    detail(paper, T, BH, BW, bx + side * (BD / 2 - T / 2), BH / 2, bz);
    detail(paper, BD - 2 * T, BH, T, bx, BH / 2, bz + side * (BW / 2 - T / 2));
  }
  detail("#d6d2c8", BD - 2 * T, T, BW - 2 * T, bx, T / 2, bz);
  const lidX = bx + BD / 2 - T / 2;
  detail("#a9824f", 0.008, 0.22, BW, lidX, BH + 0.11, bz);
  detail("#f6f5f1", 0.002, 0.13, 0.24, lidX - 0.005, BH + 0.12, bz);
  // A book: cream pages between two boards, joined by the spine
  function book(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, cover: string) {
    const place = (g: BufferGeometry) => g.rotateY(yaw).translate(x, y, z);
    tint(place(new BoxGeometry(w - 0.006, h - 0.008, d - 0.008).translate(0.003, 0, 0)), "#e9e2cf");
    for (const s of [-1, 1]) tint(place(new BoxGeometry(w, 0.004, d).translate(0, s * (h / 2 - 0.002), 0)), cover);
    tint(place(new BoxGeometry(0.004, h - 0.008, d).translate(-w / 2 + 0.002, 0, 0)), cover);
  }
  book(0.17, 0.035, 0.24, bx - 0.03, T + 0.0175, bz - 0.05, 0.15, "#7a2430");
  book(0.15, 0.03, 0.21, bx - 0.02, T + 0.035 + 0.015, bz - 0.045, -0.2, "#24406b");
  const bottle = [bx + 0.1, bz + 0.15] as const;
  tint(new CylinderGeometry(0.034, 0.034, 0.2, 16).translate(bottle[0], T + 0.1, bottle[1]), "#b9d6e3");
  tint(new CylinderGeometry(0.016, 0.034, 0.035, 16).translate(bottle[0], T + 0.2175, bottle[1]), "#b9d6e3");
  tint(new CylinderGeometry(0.017, 0.017, 0.022, 12).translate(bottle[0], T + 0.246, bottle[1]), "#2f6fb5");
  tint(new RoundedBoxGeometry(0.18, 0.05, 0.07, 2, 0.02).translate(bx - 0.05, T + 0.025, bz + 0.14), "#3b4a6b");
  block(bx, bz, BD, BW);
  for (const x of [px - 0.22, px - 0.63]) {
    // A tapered tub, the liner folded over its rim, and a domed lid with a grey swing flap.
    const dome = (r: number, from: number, sweep: number) =>
      new CylinderGeometry(r, r, 0.38, 14, 1, false, from, sweep).scale(1, 1, 0.8).rotateZ(Math.PI / 2);
    const shell = "#b3b5b4";
    tint(new CylinderGeometry(0.25, 0.2, 0.56, 4, 1).rotateY(Math.PI / 4).translate(x, 0.28, pz), shell);
    tint(new CylinderGeometry(0.268, 0.258, 0.13, 4, 1).rotateY(Math.PI / 4).translate(x, 0.525, pz), ink);
    tint(new BoxGeometry(0.42, 0.028, 0.42).translate(x, 0.602, pz), shell);
    tint(
      dome(0.2, 0, Math.PI)
        .rotateY(Math.PI / 2)
        .translate(x, 0.612, pz),
      shell,
    );
    tint(
      dome(0.206, 0.45, 1.5)
        .scale(0.8, 1, 1)
        .rotateY(Math.PI / 2)
        .translate(x, 0.612, pz),
      "#5f636a",
    );
  }
  const plant = px - 1.09;
  contacts.push(new Vector3(plant, 0, pz), new Vector3(copier.x, 0, copier.z));
  tint(new CylinderGeometry(0.18, 0.125, 0.24, 16).translate(plant, 0.12, pz), "#ac874d");
  tint(new SphereGeometry(0.23, 16, 12).translate(plant, 0.43, pz), "#315834");
  block(px - 0.66, pz, 1.33, 0.45);
  for (const { z, w } of vents) {
    box(wood, DEPTH, CEILING, w, divider, CEILING / 2, z);
    block(divider, z, DEPTH, w);
    for (const y of [0.23, 2.53]) {
      face(white, w - 0.22, 0.18, divider + 0.171, y, z, Math.PI / 2);
      for (let j = -3; j <= 3; j++) face(dark, w - 0.27, 0.011, divider + 0.177, y + 0.021 * j, z, Math.PI / 2);
    }
  }
  for (const { x, z, yaw, rolling } of chairs) {
    chair(x, z, yaw, rolling);
    await pause();
  }
  function chair(x: number, z: number, yaw: number, rolling: boolean) {
    contacts.push(new Vector3(x, 0, z));
    const part = (g: BufferGeometry, list = dark) => list.push(g.rotateY(yaw).translate(x, 0, z));
    if (rolling) {
      part(new RoundedBoxGeometry(0.46, 0.065, 0.44, 1, 0.03).translate(0, 0.45, 0), cushions);
      part(new CylinderGeometry(0.038, 0.05, 0.33, 8).translate(0, 0.253, 0));
      for (let i = 0; i < 5; i++) {
        const a = (i * 2 * Math.PI) / 5;
        part(new BoxGeometry(0.05, 0.04, 0.27).translate(0, 0.07, 0.155).rotateY(a));
        part(new CylinderGeometry(0.033, 0.033, 0.05, 6).translate(0, 0.025, 0.265).rotateY(a));
      }
      for (const s of [-1, 1]) {
        part(new BoxGeometry(0.028, 0.18, 0.038).translate(s * 0.215, 0.57, 0.1));
        part(new BoxGeometry(0.048, 0.032, 0.28).translate(s * 0.215, 0.675, 0));
      }
      part(new RoundedBoxGeometry(0.46, 0.55, 0.077, 1, 0.038).rotateX(0.11).translate(0, 0.755, 0.234), cushions);
    } else {
      // The stacking chair of the photos: a thin moulded seat on splayed tubes, its perforated back leaning out.
      const seat = new BoxGeometry(0.44, 0.02, 0.43, 2, 1, 4);
      const p = seat.getAttribute("position");
      for (let i = 0; i < p.count; i++) {
        const across = p.getX(i) / 0.22,
          along = p.getZ(i) / 0.215;
        p.setY(i, p.getY(i) + 0.445 + 0.014 * across ** 2 - 0.03 * Math.max(0, -along) ** 2);
      }
      seat.computeVertexNormals();
      part(seat);
      const tube = (from: Vector3, to: Vector3) =>
        part(
          new CylinderGeometry(0.011, 0.011, from.distanceTo(to), 5, 1, true)
            .rotateX(Math.PI / 2)
            .lookAt(to.clone().sub(from))
            .translate((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2),
        );
      for (const s of [-1, 1]) {
        const front = new Vector3(s * 0.2, 0.43, -0.15),
          rear = new Vector3(s * 0.21, 0.43, 0.15);
        tube(new Vector3(s * 0.21, 0, -0.21), front);
        tube(front, rear);
        tube(new Vector3(s * 0.23, 0, 0.27), rear);
        tube(rear, new Vector3(s * 0.212, 0.7, 0.232));
      }
      const rest = new PlaneGeometry(1, 1, 6, 2);
      const q = rest.getAttribute("position");
      for (let i = 0; i < q.count; i++) {
        const x = q.getX(i),
          up = q.getY(i) + 0.5;
        // Wider towards the top, hollow towards the sitter.
        q.setXYZ(i, x * (0.45 + 0.06 * up), 0.55 + 0.29 * up, 0.205 + 0.105 * up - 0.2 * x * x);
      }
      rest.computeVertexNormals();
      part(rest, fabric);
    }
  }
  function pedestal(x: number, z: number) {
    contacts.push(new Vector3(x, 0, z));
    trim.push(
      new CylinderGeometry(0.29, 0.31, 0.044, 20).translate(x, 0.022, z),
      new CylinderGeometry(0.13, 0.13, 0.656, 16).translate(x, 0.372, z),
    );
  }
  for (const { x, z } of islands) {
    trim.push(new CylinderGeometry(0.88, 0.88, 0.05, 48).translate(x, 0.725, z));
    pedestal(x, z);
    for (const sign of [-1, 1]) block(x, z + sign * RADIUS, 0.95, 0.66);
  }
  for (const { x, z, w, d, oval } of study) {
    if (oval) {
      const r = d / 2,
        half = w / 2 - r;
      const top = new Shape();
      top.absarc(half, 0, r, -Math.PI / 2, Math.PI / 2, false);
      top.absarc(-half, 0, r, Math.PI / 2, Math.PI * 1.5, false);
      top.closePath();
      tables.push(
        new ExtrudeGeometry(top, { depth: 0.045, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 2 })
          .rotateX(-Math.PI / 2)
          .translate(x, 0.697, z),
      );
      for (const sign of [-1, 1]) {
        const leg = x + sign * (w / 2 - 0.92);
        contacts.push(new Vector3(leg, 0, z));
        detail(graphite, 0.31, 0.68, 0.46, leg, 0.37, z);
        detail("#696f79", 0.4, 0.055, 0.59, leg, 0.0275, z);
      }
    } else {
      const slate = "#4f5d6b";
      tint(new RoundedBoxGeometry(w, 0.066, d, 3, 0.033).translate(x, 0.717, z), slate);
      detail(slate, 1.2, 0.4, 0.03, x, 0.48, z);
      for (const sign of [-1, 1]) {
        const leg = x + sign * 0.66;
        detail(slate, 0.2, 0.66, 0.3, leg, 0.354, z);
        detail(slate, 0.28, 0.05, 0.56, leg, 0.025, z);
        contacts.push(new Vector3(leg, 0, z));
      }
    }
    block(x, z, w, d + 0.96);
  }
  function monitor(x: number, z: number, yaw: number) {
    box(dark, 0.49, 0.3, 0.04, x, 1.025, z, yaw);
    box(dark, 0.05, 0.125, 0.055, x, 0.8125, z, yaw);
    box(dark, 0.4, 0.014, 0.14, x + 0.23 * Math.sin(yaw), 0.757, z + 0.23 * Math.cos(yaw), yaw);
  }
  for (const { x, z, yaw, w, d, pc, end, striped } of carrels) {
    // Measured from the middle of the desk: u along it, v towards the chair.
    const at = (g: BufferGeometry, u: number, y: number, v: number) =>
      g.translate(u, y, v).rotateY(yaw).translate(x, 0, z);
    const board = (bw: number, h: number, bd: number, u: number, y: number, v: number) =>
      wood.push(at(new BoxGeometry(bw, h, bd), u, y, v));
    const mark = (hex: string, bw: number, h: number, bd: number, u: number, y: number, v: number) =>
      tint(at(new BoxGeometry(bw, h, bd), u, y, v), hex);
    const inner = w - 0.048,
      rear = -d / 2;
    tint(at(slab(pc ? w : inner, 0.04, d - 0.06), 0, 0.73, 0.01), graphite);
    // The computers share an open bench: legs below the counter, posts up to one book shelf.
    const low = pc ? 0.71 : 1.35;
    board(inner, low, 0.04, 0, low / 2, rear + 0.02);
    board(inner, 0.07, 0.28, 0, 1.225, rear + 0.18);
    for (const s of [-1, 1]) {
      const u = s * (w / 2 - 0.012);
      board(0.024, low, pc ? 0.76 : d, u, low / 2, 0);
      if (pc) board(0.024, 0.66, 0.36, u, 1.08, -0.2);
    }
    for (const y of [0.34, 0.48, 0.62]) {
      if (end) mark(stripe, 0.006, 0.057, d, end * (w / 2 + 0.003), y, 0);
      if (striped) mark(stripe, w, 0.057, 0.006, 0, y, rear - 0.003);
    }
    if (pc) monitor(x - 0.11 * Math.sin(yaw), z - 0.11 * Math.cos(yaw), yaw);
    else {
      mark("#f8f5e9", 0.15, 0.09, 0.02, 0.33, 1.03, rear + 0.05);
      for (const u of [0.3, 0.36]) mark(graphite, 0.028, 0.032, 0.006, u, 1.03, rear + 0.063);
    }
    // The chair needs room behind it as well.
    const across = Math.abs(Math.sin(yaw)) > 0.5,
      reach = d + 0.42;
    block(x + 0.21 * Math.sin(yaw), z + 0.21 * Math.cos(yaw), across ? reach : w, across ? w : reach);
  }
  {
    const { x, z } = reception;
    wood.push(
      arcSlab(x, z, 0.5, 1.24, 0.12, Math.PI - 0.12, 0.71, 0.04),
      arcSlab(x, z, 0.46, 0.5, 0.12, Math.PI - 0.12, 0, 1.12),
    );
    for (const y of bands) trim.push(arcSlab(x, z, 0.453, 0.46, 0.12, Math.PI - 0.12, y, 0.045));
    // Bowed public face, with a raised transaction ledge around the pier.
    const front = (ra: number, rb: number, y: number, h: number) =>
      arcSlab(x, z + 1.45, ra, rb, -Math.PI / 2 - 0.85, -Math.PI / 2 + 0.85, y, h);
    wood.push(front(1.85, 1.91, 0, 1.12), front(1.77, 1.96, 1.12, 0.035));
    for (const y of [0.22, 0.36, 0.5, 0.82, 0.96]) trim.push(front(1.91, 1.916, y, 0.045));
    for (const s of [-1, 1]) box(wood, 0.035, 0.71, 0.46, x + s * 1.04, 0.355, z + 0.39);
    monitor(x + 0.52, z + 0.65, 0.15);
    block(x, z + 0.39, 2.96, 1.74);
  }
  {
    const { x, z } = copier;
    box(white, 0.95, CEILING, 0.12, x - 0.06, CEILING / 2, z - 0.385);
    detail(skirting, 0.95, 0.095, 0.134, x - 0.06, 0.0475, z - 0.385);
    block(x - 0.06, z - 0.385, 0.95, 0.12);
    box(dark, 0.63, 0.75, 0.65, x, 0.375, z);
    box(dark, 0.63, 0.24, 0.39, x, 0.87, z - 0.13);
    box(dark, 0.64, 0.085, 0.66, x, 1.025, z);
    box(dark, 0.44, 0.15, 0.56, x - 0.09, 1.14, z);
    box(dark, 0.26, 0.032, 0.49, x + 0.18, 1.17, z);
    for (let i = 0; i < 5; i++) {
      box(white, 0.226, 0.188, 0.285, x + 0.19, 0.135 + i * 0.194, z + 0.2);
      if (i < 3) detail("#393a40", 0.2, 0.047, 0.012, x - 0.09, 0.17 + i * 0.116, z + 0.327);
    }
    dark.push(new BoxGeometry(0.26, 0.05, 0.16).rotateX(0.4).translate(x + 0.19, 1.067, z + 0.36));
    printed.push(
      sign("screen", 0.224, 0.126)
        .rotateX(0.4 - Math.PI / 2)
        .translate(x + 0.19, 1.096, z + 0.372),
    );
    detail("#c6c4be", 0.155, 0.087, 0.006, x - 0.21, 0.55, z + 0.328);
    detail("#b33e37", 0.09, 0.025, 0.006, x - 0.23, 0.64, z + 0.328);
    detail("#227976", 0.27, 0.062, 0.21, x - 0.11, 0.781, z + 0.2);
    detail("#f6f4ea", 0.23, 0.005, 0.17, x - 0.11, 0.814, z + 0.2);
    detail("#f1c54e", 0.085, 0.004, 0.09, x - 0.08, 0.819, z + 0.22);
    for (let j = 0; j < 6; j++) detail(graphite, 0.003, 0.007, 0.29, x - 0.317, 0.57 + j * 0.018, z + 0.075);
    block(x, z, 0.63, 0.65);
  }
  const woodMap = texture("maple", "#b99772");
  woodMap.repeat.set(2, 1);
  const slotsMap = uprightTexture(aniso);
  const tableMap = texture("birch", "#bb9567");
  tableMap.repeat.set(3, 5);
  const upholstery = texture("upholstery", "#2b2a2a");
  upholstery.repeat.set(3, 3);
  for (const [parts, material] of [
    [
      wood,
      new MeshStandardMaterial({
        map: woodMap,
        bumpMap: woodMap,
        bumpScale: 0.001,
        roughness: 0.58,
        vertexColors: true,
      }),
    ],
    [back, new MeshStandardMaterial({ map: woodMap, color: "#b8b3ab", vertexColors: true })],
    [tables, new MeshStandardMaterial({ map: tableMap, bumpMap: tableMap, bumpScale: 0.001, roughness: 0.46 })],
    [cushions, new MeshStandardMaterial({ map: upholstery, roughness: 0.54 })],
    [trim, new MeshStandardMaterial({ color: "#818794", roughness: 0.46, vertexColors: true })],
    [slots, new MeshStandardMaterial({ map: slotsMap, bumpMap: slotsMap, bumpScale: 0.0015 })],
    [steel, new MeshStandardMaterial({ map: texture("steel", "#c0b298"), roughness: 0.47, vertexColors: true })],
    [dark, new MeshStandardMaterial({ color: "#202125", roughness: 0.62 })],
    [white, new MeshStandardMaterial({ map: texture("paint", "#e1e1df"), color: "#eeeff2", vertexColors: true })],
    [
      fabric,
      new MeshStandardMaterial({ map: chairBackTexture(aniso), color: "#2a2a2c", alphaTest: 0.5, side: DoubleSide }),
    ],
    [fittings, new MeshStandardMaterial({ vertexColors: true })],
    [accents, new MeshStandardMaterial({ vertexColors: true, roughness: 0.57 })],
    [glazing, new MeshBasicMaterial({ map: texture("window", "#dbecff"), toneMapped: false })],
    [
      lamps,
      new MeshBasicMaterial({
        map: texture("led", "#ffffff"),
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
    ],
    [printed, new MeshBasicMaterial({ map: signsTexture(aniso), toneMapped: false })],
    [lights, new MeshBasicMaterial({ color: "#fffefa", toneMapped: false })],
  ] as const) {
    const cells = new Map<string, BufferGeometry[]>();
    for (const g of parts) {
      g.computeBoundingBox();
      const c = g.boundingBox!.getCenter(new Vector3());
      if (material.vertexColors && !g.hasAttribute("color")) finishPanel(g, niches.get(g));
      const key =
        parts === fittings ||
        parts === white ||
        parts === dark ||
        parts === accents ||
        parts === glazing ||
        parts === printed ||
        parts === lamps ||
        parts === slots ||
        parts === cushions ||
        parts === lights ||
        parts === fabric ||
        parts === tables
          ? "all"
          : Math.floor(c.x / (WIDTH / 2 + 0.1)) + "," + Math.floor(c.z / 10);
      const batch = cells.get(key) ?? [];
      // Keep corners shared: unrolling every box into loose triangles costs half as many vertices again.
      if (!g.index) g.setIndex(Array.from({ length: g.getAttribute("position").count }, (_, i) => i));
      batch.push(g);
      cells.set(key, batch);
    }
    for (const batch of cells.values()) {
      const mesh = new Mesh(mergeGeometries(batch), material);
      mesh.castShadow = parts === wood || parts === steel || parts === dark || parts === tables || parts === cushions;
      mesh.receiveShadow = true;
      (parts === fittings || parts === lamps || parts === lights ? ceiling : scene).add(mesh);
      await pause();
    }
  }
  await buildBooks(scene, columns, aniso, pause);
  return obstacles;
}
