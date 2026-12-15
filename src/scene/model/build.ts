import {
  BoxGeometry,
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
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { exitTexture, chairMeshTexture, uprightTexture, type roomTextures } from "../textures";
import {
  BOARD,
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
  outline,
  doors,
  windows,
  chairs,
  carrels,
  carrelWidth,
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
    labels: BufferGeometry[] = [],
    fabric: BufferGeometry[] = [],
    lights: BufferGeometry[] = [];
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
    for (let i = 0; i < col.shelves; i++) {
      const y = base + i * col.gap + BOARD / 2;

      board(frame, inner, BOARD, DEPTH - 0.026, 0, y, 0.006);
      if (col.steel) board(steel, inner, 0.009, 0.012, 0, y - BOARD / 2, d / 2 - 0.014);
      board(labels, 0.16, 0.019, 0.005, 0, y, d / 2 - 0.005);
    }
    await pause();
  }
  // One solid post between the two squared-off ends of each angled run.
  const byId = new Map(columns.map((c) => [c.id, c]));
  function joint(first: string, last: string) {
    const a = byId.get(first)!,
      b = byId.get(last)!;
    const corner = (col: Column, s: number, t: number) =>
      new Vector3((s * col.width) / 2, 0, (t * col.depth) / 2)
        .applyAxisAngle(new Vector3(0, 1, 0), col.angle)
        .add(col.center);
    const points = [corner(a, 1, 1), corner(b, -1, 1), corner(b, -1, -1), corner(a, 1, -1)];
    const shape = new Shape();
    points.forEach(({ x, z }, i) => (i ? shape.lineTo(x, z) : shape.moveTo(x, z)));
    wood.push(
      new ExtrudeGeometry(shape, { depth: CEILING, bevelEnabled: false }).rotateX(Math.PI / 2).translate(0, CEILING, 0),
    );
  }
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
      const edge = stackX + s * (1.5 * bay + 0.015);
      box(wood, 0.03, 2.15, depth + 0.02, edge, 1.075, mid);
      for (const y of [...bands, 1.92]) box(trim, 0.005, 0.047, depth - 0.03, edge + s * 0.0175, y, mid);
    }
  }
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
  for (const { x, z, width, yaw, outer } of wallRuns) {
    if (outer) face(white, width, CEILING, x, CEILING / 2, z, yaw);
    else box(white, width, CEILING, 0.12, x, CEILING / 2, z, yaw);
    // Square walls inside the bounding box keep the camera out of the rooms cut from the plan.
    const along = Math.abs(Math.cos(yaw)),
      across = Math.abs(Math.sin(yaw));
    if (along * across < 1e-6 && Math.abs(x) < X && Math.abs(z) < Z)
      block(x, z, along * width + 0.12, across * width + 0.12);
  }
  for (const { x, z, width, yaw, hinge, glass } of doors) {
    box(white, width, CEILING - 2.23, 0.12, x, (CEILING + 2.23) / 2, z, yaw);
    if (x === door.x && z === door.z) continue;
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
    block(x, z, 0.54, 0.54);
  }
  const tiles = texture("ceiling", "#b7b3ad");
  tiles.repeat.set(WIDTH / 4.8, LENGTH / 4.8);
  scene.add(
    new Mesh(
      footprint(false).translate(0, CEILING, 0),
      new MeshBasicMaterial({ map: tiles, color: "#c5c4c1", toneMapped: false }),
    ),
  );
  for (let z = -8.4; z < 17; z += 1.8)
    lights.push(new PlaneGeometry(0.28, 0.28).rotateX(Math.PI / 2).translate(-9.04, 3.085, z));
  for (const z of [-10.4, -5.6]) {
    box(white, 0.84, 0.04, 0.84, 7.7, CEILING - 0.02, z);
    trim.push(new PlaneGeometry(0.65, 0.65).rotateX(Math.PI / 2).translate(7.7, CEILING - 0.041, z));
  }
  for (const c of islands) {
    trim.push(new RingGeometry(2.92, 3.1, 64).rotateX(Math.PI / 2).translate(c.x, 3.06, c.z));
    for (let i = 0; i < 10; i++) {
      const a = (i * Math.PI) / 5;
      trim.push(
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
  for (const { x, z, yaw, width } of windows) {
    const internal = Math.abs(x) < X && Math.abs(z) < Z;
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
    pane(steel, width, 1.12, 0, 0.072);
    pane(dark, width - 0.1, 1, 0, 0.08);
    if (!internal) {
      pane(steel, 0.05, 1, 0, 0.095);
      for (const sign of [-1, 1])
        face(steel, width, 0.045, x + 0.096 * Math.sin(yaw), 2 + sign * 0.42, z + 0.096 * Math.cos(yaw), yaw);
    }
    const count = internal ? 2 : 16;
    for (let i = 1; i < count; i++)
      pane(white, i % 4 === 0 || internal ? 0.043 : 0.013, 1, width * (i / count - 0.5), 0.09);
  }
  const entrance = (list: BufferGeometry[], w: number, h: number, y: number, z: number, inset: number) =>
    face(list, w, h, door.x - inset, y, door.z + z, -Math.PI / 2);
  entrance(wood, 1.64, 2.23, 1.115, 0, 0.025);
  // Frame the glazed leaf and fixed sidelight separately.
  for (const z of [-0.79, 0.79]) box(wood, 0.095, 2.23, 0.06, door.x - 0.075, 1.115, door.z + z);
  box(wood, 0.095, 0.07, 1.52, door.x - 0.075, 2.195, door.z);
  for (const z of [-0.29, 0.49]) {
    const w = z < 0 ? 0.89 : 0.48;
    entrance(trim, w, 2.02, 1.1, z, 0.035);
    entrance(steel, w - 0.05, 1.85, 1.08, z, 0.038);
    entrance(trim, w - 0.12, 1.71, 1.1, z, 0.041);
    entrance(steel, w, 0.07, 1, z, 0.045);
  }
  entrance(white, 0.31, 0.45, 1.48, -0.29, 0.05);
  box(trim, 0.07, 0.32, 0.03, door.x - 0.09, 1.03, door.z + 0.18);
  scene.add(
    new Mesh(
      new PlaneGeometry(0.51, 0.25).rotateY(-Math.PI / 2).translate(door.x - 0.13, 2.43, door.z),
      new MeshBasicMaterial({ map: exitTexture(), toneMapped: false }),
    ),
  );
  // Beside the exit: the notice board, a banded wall panel and the sign on the pier.
  face(wood, 0.9, 0.62, door.x - 1, 1.6, 10.37, Math.PI);
  for (let i = 0; i < 3; i++) face(white, 0.19, 0.27, door.x - 1.28 + i * 0.28, 1.6, 10.36, Math.PI);
  face(wood, 0.62, 2.23, door.x - 2.2, 1.115, 10.37, Math.PI);
  for (const y of bands) face(trim, 0.62, 0.045, door.x - 2.2, y, 10.36, Math.PI);
  face(trim, 0.36, 0.49, exitPier.x - 0.275, 1.62, exitPier.z, -Math.PI / 2);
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
    part(new RoundedBoxGeometry(0.46, 0.065, 0.44, 1, 0.03).translate(0, 0.45, 0), cushions);
    if (rolling) {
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
      for (const s of [-1, 1]) {
        for (const t of [-1, 1]) part(new BoxGeometry(0.023, 0.418, 0.023).translate(s * 0.2, 0.209, t * 0.18));
        part(new BoxGeometry(0.022, 0.36, 0.022).translate(s * 0.2, 0.66, 0.2));
      }
      part(new PlaneGeometry(0.4, 0.29).translate(0, 0.704, 0.2), fabric);
    }
  }
  function pedestal(x: number, z: number, top = 0.7) {
    contacts.push(new Vector3(x, 0, z));
    trim.push(
      new CylinderGeometry(0.29, 0.31, 0.044, 20).translate(x, 0.022, z),
      new CylinderGeometry(0.13, 0.13, top - 0.044, 16).translate(x, (top + 0.044) / 2, z),
    );
  }
  for (const { x, z } of islands) {
    trim.push(new CylinderGeometry(0.88, 0.88, 0.05, 48).translate(x, 0.725, z));
    pedestal(x, z);
    for (const sign of [-1, 1]) block(x, z + sign * RADIUS, 0.95, 0.66);
  }
  for (const { x, z, w, d, oval } of study) {
    if (oval) tables.push(new CylinderGeometry(1, 1, 0.05, 48).scale(w / 2, 1, d / 2).translate(x, 0.725, z));
    else box(trim, w, 0.04, d, x, 0.73, z);
    for (const sign of [-1, 1]) pedestal(x + (sign * w) / 4, z, oval ? 0.7 : 0.71);
    block(x, z, w, d + 0.96);
  }
  function monitor(x: number, z: number, yaw: number) {
    box(dark, 0.49, 0.3, 0.04, x, 1.025, z, yaw);
    box(dark, 0.05, 0.125, 0.055, x, 0.8125, z, yaw);
    box(dark, 0.4, 0.014, 0.14, x + 0.23 * Math.sin(yaw), 0.757, z + 0.23 * Math.cos(yaw), yaw);
  }
  for (const { x, z, yaw, pc } of carrels) {
    const side = Math.cos(yaw);
    box(trim, pc ? carrelWidth : 1.016, 0.04, 0.74, x, 0.73, z + side * 0.01);
    // The computers share an open bench: legs below the counter, posts up to one book shelf.
    const low = pc ? 0.71 : 1.34;
    box(wood, 1.016, low, 0.04, x, low / 2, z - side * 0.38);
    box(wood, 1.016, 0.04, 0.34, x, 1.3, z - side * 0.19);
    for (const s of [-1, 1]) {
      box(wood, 0.024, low, 0.76, x + s * 0.52, low / 2, z);
      if (pc) box(wood, 0.024, 0.66, 0.36, x + s * 0.52, 1.08, z - side * 0.2);
    }
    if (pc) monitor(x, z - side * 0.11, yaw);
    else
      for (const sign of [-1, 1]) {
        if (carrels.some((c) => c.z === z && Math.abs(c.x - x - sign * carrelWidth) < 0.001)) continue;
        for (const y of bands) box(trim, 0.006, 0.045, 0.76, x + sign * 0.535, y, z);
      }
    block(x, z + side * 0.22, carrelWidth, 1.22);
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
  box(dark, 0.78, 1.05, 0.72, copier.x, 0.525, copier.z);
  box(trim, 0.75, 0.12, 0.7, copier.x, 1.11, copier.z);
  box(dark, 0.56, 0.15, 0.52, copier.x, 1.245, copier.z);
  for (const y of [0.25, 0.5, 0.75]) box(trim, 0.012, 0.018, 0.54, copier.x - 0.395, y, copier.z);
  box(dark, 0.12, 0.07, 0.31, copier.x - 0.43, 1.1, copier.z);
  box(trim, 0.08, 0.005, 0.23, copier.x - 0.43, 1.1375, copier.z);
  block(copier.x, copier.z, 0.78, 0.72);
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
    [labels, new MeshStandardMaterial({ color: "#255ab4" })],
    [dark, new MeshStandardMaterial({ color: "#202125", roughness: 0.62 })],
    [white, new MeshStandardMaterial({ map: texture("paint", "#e1e1df"), vertexColors: true })],
    [fabric, new MeshStandardMaterial({ map: chairMeshTexture(), color: "#272729", alphaTest: 0.5, side: DoubleSide })],
    [lights, new MeshBasicMaterial({ color: "#fffefa", toneMapped: false })],
  ] as const) {
    const cells = new Map<string, BufferGeometry[]>();
    for (const g of parts) {
      g.computeBoundingBox();
      const c = g.boundingBox!.getCenter(new Vector3());
      if (material.vertexColors) finishPanel(g, niches.get(g));
      const key =
        parts === labels ||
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
      scene.add(mesh);
      await pause();
    }
  }
  await buildBooks(scene, columns, aniso, pause);
  return obstacles;
}
