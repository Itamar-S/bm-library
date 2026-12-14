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
  type Column,
} from "./room";
import { buildBooks } from "./books";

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
      const inset = depth / 2 - (col.double ? Math.abs(offset) : offset);
      light *= 1 - 0.77 * Math.min(1, Math.max(0, inset / DEPTH));
    }
    shade.push(light, light, light);
  }
  g.setAttribute("color", new Float32BufferAttribute(shade, 3));
}

export function buildRoom(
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
    board(base > 0.2 ? wood : trim, inner, base, d - 0.036, 0, base / 2, 0);
    const rear = col.double ? 0 : -d / 2;
    const brace = col.steel && /^[h-s]2$/.test(col.id);
    if (brace) {
      const span = H - base - 0.02;
      for (const sign of [-1, 1])
        trim.push(
          new BoxGeometry(0.014, Math.hypot(inner - 0.02, span), 0.005)
            .rotateZ(sign * Math.atan2(inner - 0.02, span))
            .translate(0, (H + base) / 2, rear + 0.011 + sign * 0.003)
            .rotateY(angle)
            .translate(center.x, 0, center.z),
        );
    } else if (!/^[h-s]5$/.test(col.id))
      board(col.steel ? steel : back, inner, H - base, 0.014, 0, (base + H) / 2, col.double ? 0 : rear + 0.007);
    for (let i = 0; i < col.shelves; i++) {
      const y = base + i * col.gap + BOARD / 2;
      for (const sign of col.double ? [1, -1] : [1]) {
        board(frame, inner, BOARD, DEPTH - 0.026, 0, y, sign * (d / 2 - DEPTH / 2 + 0.006));
        if (col.steel) board(steel, inner, 0.009, 0.012, 0, y - BOARD / 2, d / 2 - 0.014);
        board(labels, 0.15, 0.016, 0.005, 0, y, sign * (d / 2 - 0.002));
      }
    }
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
      new ExtrudeGeometry(shape, { depth: builtIn, bevelEnabled: false }).rotateX(Math.PI / 2).translate(0, builtIn, 0),
    );
  }
  joint("a12", "a13");
  joint("a14", "a15");
  joint("z6", "z1");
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
  for (const s of [-1, 1]) {
    face(white, WIDTH, CEILING, 0, CEILING / 2, s * Z, s === 1 ? Math.PI : 0);
    face(white, LENGTH, CEILING, s * X, CEILING / 2, 0, (-s * Math.PI) / 2);
  }
  const tiles = texture("ceiling", "#b7b3ad");
  tiles.repeat.set(WIDTH / 4.8, LENGTH / 4.8);
  scene.add(
    new Mesh(
      new PlaneGeometry(WIDTH, LENGTH).rotateX(Math.PI / 2).translate(0, CEILING, 0),
      new MeshBasicMaterial({ map: tiles, toneMapped: false }),
    ),
  );
  for (let z = -8.4; z < 17; z += 1.8)
    lights.push(new PlaneGeometry(0.28, 0.28).rotateX(Math.PI / 2).translate(-7.54, 3.085, z));
  for (const c of islands) {
    trim.push(new RingGeometry(2.92, 3.1, 64).rotateX(Math.PI / 2).translate(c.x, 3.06, c.z));
    for (let i = 0; i < 10; i++) {
      const a = (i * Math.PI) / 5;
      trim.push(
        new PlaneGeometry(2.4, 0.16)
          .rotateX(Math.PI / 2)
          .translate(1.71, 3.055, 0)
          .rotateY(a)
          .translate(c.x, 0, c.z),
      );
    }
    for (const r of [0.37, 0.49])
      lights.push(new RingGeometry(r - 0.045, r, 40).rotateX(Math.PI / 2).translate(c.x, 2.39 + r * 0.8, c.z));
  }
  function windowPane(x: number, z: number, yaw: number) {
    const pane = (list: BufferGeometry[], w: number, h: number, along: number, inset: number) =>
      face(
        list,
        w,
        h,
        x + along * Math.cos(yaw) + inset * Math.sin(yaw),
        2,
        z - along * Math.sin(yaw) + inset * Math.cos(yaw),
        yaw,
      );
    pane(steel, 2.62, 1.12, 0, 0.024);
    pane(dark, 2.49, 0.99, 0, 0.032);
    for (let i = -7; i <= 7; i++) pane(white, i % 4 === 0 ? 0.043 : 0.013, 0.99, 0.16 * i, 0.04);
  }
  for (const x of [-2.6, 0.55, 3.7, 6.85]) windowPane(x, -Z, 0);
  for (const x of [1.4, 4.55]) windowPane(x, Z, Math.PI);
  for (const z of [-14.6, -10, -5, 0, 5, 9]) windowPane(X, z, -Math.PI / 2);
  const entrance = (list: BufferGeometry[], w: number, h: number, y: number, z: number, inset: number) =>
    face(list, w, h, X - inset, y, door.z + z, -Math.PI / 2);
  entrance(wood, 1.64, 2.23, 1.115, 0, 0.025);
  // Frame the glazed leaf and fixed sidelight separately.
  for (const z of [-0.79, 0.79]) box(wood, 0.095, 2.23, 0.06, X - 0.075, 1.115, door.z + z);
  box(wood, 0.095, 0.07, 1.52, X - 0.075, 2.195, door.z);
  for (const z of [-0.29, 0.49]) {
    const w = z < 0 ? 0.89 : 0.48;
    entrance(trim, w, 2.02, 1.1, z, 0.035);
    entrance(steel, w - 0.05, 1.85, 1.08, z, 0.038);
    entrance(dark, w - 0.12, 1.71, 1.1, z, 0.041);
    entrance(steel, w, 0.07, 1, z, 0.045);
  }
  entrance(white, 0.31, 0.45, 1.48, -0.29, 0.05);
  box(trim, 0.07, 0.32, 0.03, X - 0.09, 1.03, door.z + 0.18);
  scene.add(
    new Mesh(
      new PlaneGeometry(0.47, 0.176).rotateY(-Math.PI / 2).translate(X - 0.13, 2.43, door.z),
      new MeshBasicMaterial({ map: exitTexture(), toneMapped: false }),
    ),
  );
  entrance(wood, 0.95, 0.59, 1.55, -1.67, 0.032);
  for (let i = 0; i < 3; i++) entrance(white, 0.19, 0.27, 1.54, -1.95 + i * 0.28, 0.041);
  for (const z of vents) {
    const w = z < -10 ? 2.6 : 1.5;
    box(wood, DEPTH, CEILING, w, divider, CEILING / 2, z);
    block(divider, z, DEPTH, w);
    for (const y of [0.23, 2.53]) {
      face(white, w - 0.22, 0.18, divider + 0.171, y, z, Math.PI / 2);
      for (let j = -3; j <= 3; j++) face(dark, w - 0.27, 0.011, divider + 0.177, y + 0.021 * j, z, Math.PI / 2);
    }
  }
  // Service partition behind T, and door at the stack end of the lobby.
  box(white, 4.74, CEILING, 0.1, -6.03, CEILING / 2, -9.56);
  box(white, 0.12, CEILING, 7.79, -4.99, CEILING / 2, -13.505);
  block(-4.99, -13.505, 0.12, 7.79);
  block(-6.03, -9.56, 4.74, 0.1);
  box(white, 0.12, CEILING, 5.38, divider, CEILING / 2, 14.71);
  block(divider, 14.71, 0.12, 5.38);
  face(wood, 1, 2.14, divider + 0.067, 1.07, 13.15, Math.PI / 2);
  face(dark, 0.36, 1.2, divider + 0.074, 1.36, 13.15, Math.PI / 2);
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
    for (let i = 0; i < 5; i++) {
      const a = (2 * Math.PI * i) / 5 + 0.32;
      chair(x + 1.12 * Math.sin(a), z + 1.12 * Math.cos(a), a, true);
    }
    for (const sign of [-1, 1]) block(x, z + sign * RADIUS, 0.95, 0.66);
  }
  for (const { x, z } of study) {
    tables.push(new CylinderGeometry(1, 1, 0.05, 48).scale(1.72, 1, 0.72).translate(x, 0.725, z));
    for (const s of [-1, 1]) {
      pedestal(x + s * 0.91, z);
      for (const i of [-1, 0, 1]) chair(x + i * 0.88, z + s * (0.96 - 0.1 * Math.abs(i)), s > 0 ? 0 : Math.PI, false);
    }
    block(x, z, 3.44, 1.96);
  }
  function monitor(x: number, z: number, yaw: number) {
    box(dark, 0.49, 0.3, 0.04, x, 1.025, z, yaw);
    box(dark, 0.05, 0.125, 0.055, x, 0.8125, z, yaw);
    box(dark, 0.4, 0.014, 0.14, x + 0.23 * Math.sin(yaw), 0.757, z + 0.23 * Math.cos(yaw), yaw);
  }
  for (let i = 0; i < 5; i++) {
    const z = -16.52 + i * 0.98;
    box(trim, 0.64, 0.04, 0.95, 8.04, 0.73, z);
    box(wood, 0.39, 0.035, 0.95, 8.17, 1.23, z);
    box(wood, 0.65, 1.48, 0.03, 8.04, 0.74, z - 0.49);
    monitor(8.15, z, -Math.PI / 2);
    chair(7.37, z, -Math.PI / 2, false);
  }
  box(wood, 0.65, 1.48, 0.03, 8.04, 0.74, -12.11);
  block(7.79, -14.56, 1.16, 4.95);
  // Raised reception return and a curved workstation around a structural pier.
  box(wood, 0.05, 1.12, 1.8, 5.67, 0.56, 16.47);
  box(wood, 2.8, 1.12, 0.05, 4.295, 0.56, 15.545);
  box(wood, 2.87, 0.04, 0.23, 4.26, 1.14, 15.545);
  box(trim, 2.75, 0.04, 0.65, 4.27, 0.73, 15.895);
  for (const y of bands) {
    box(trim, 0.006, 0.044, 1.77, 5.698, y, 16.47);
    box(trim, 2.77, 0.044, 0.006, 4.295, y, 15.517);
  }
  for (const x of [3.52, 4.94]) {
    box(wood, 0.032, 0.71, 0.65, x - 0.62, 0.355, 15.895);
    chair(x, 16.64, 0, true);
  }
  block(4.3, 16.4, 2.86, 1.9);
  box(white, 0.54, CEILING, 0.54, 5.85, CEILING / 2, 13.22);
  wood.push(
    arcSlab(5.85, 13.22, 0.48, 1.17, Math.PI, Math.PI * 1.72, 0.71, 0.04),
    arcSlab(5.85, 13.22, 0.44, 0.48, Math.PI, Math.PI * 1.72, 0, 1.12),
  );
  monitor(5.85, 12.5, Math.PI);
  chair(5.85, 11.72, Math.PI, false);
  box(dark, 0.66, 1.01, 0.6, 6.53, 0.505, 13.26);
  block(5.8, 12.77, 2.28, 1.68);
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
        parts === labels || parts === slots || parts === cushions
          ? "all"
          : Math.floor(c.x / 9) + "," + Math.floor(c.z / 9);
      const batch = cells.get(key) ?? [];
      batch.push(g.index ? g.toNonIndexed() : g);
      cells.set(key, batch);
    }
    for (const batch of cells.values()) {
      const mesh = new Mesh(mergeGeometries(batch), material);
      mesh.castShadow = parts === wood || parts === steel || parts === dark || parts === tables || parts === cushions;
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
  }
  buildBooks(scene, columns, aniso);
  return obstacles;
}
