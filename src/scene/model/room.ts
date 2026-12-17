import { Vector3 } from "three";

// Metres, with +Z towards the lobby and +X towards the entrance.
export const WIDTH = 19.8,
  LENGTH = 34.8,
  CEILING = 3.1;
const PLINTH = 0.08;
export const BOARD = 0.022,
  TOP = 0.035,
  DEPTH = 0.33;
export const RADIUS = 2.65,
  SWEEP = 1.3,
  PANEL = 0.17;
export const islands = [new Vector3(0.65, 0, 0.35), new Vector3(0.65, 0, -8.75)];

export const stacks = [15.35, 13.65, 11.95, 9.15, 7.4, 5.65, 3.9, 0.7, -1.1, -2.9, -4.7, -6.5, -9.57];
export const vents = [
  { z: 6.525, w: 1.73 },
  { z: -2.9, w: 1.58 },
  { z: -11.35, w: 2.6 },
];
export const divider = -4.86;
export const bay = 0.98;
export const wallDepth = 0.12;
export const endPanel = 0.03;
// The two long runs of A. Shelves and wall both stop at the outer faces of the first and last stack behind them.
export const runs = [
  [3.56, 9.49],
  [-6.84, 1.04],
] as const;
// The west ends open onto the B aisle. The east ends follow the stepped wall behind A.
export function stackX(z: number) {
  const end = z > 13.23 ? divider : z > 9.65 ? divider - wallDepth / 2 : divider - 0.23 - wallDepth / 2;
  return end - endPanel - 1.5 * bay;
}
export const roundHeight = 1.36;
export const builtIn = 2.45;
export interface Arc {
  c: Vector3;
  r: number;
  face: 1 | -1;
  phi: number;
}
export interface Column {
  id: string;
  center: Vector3;
  width: number;
  depth: number;
  angle: number;
  shelves: number;
  gap: number;
  height: number;
  front: Vector3;
  arc?: Arc;
  steel: boolean;
  base: number;
}

/** The mapping form numbers openings from the top. Geometry is measured from the floor. */
export function shelfBottom(col: Column, shelf: number) {
  return col.base + (col.shelves - shelf) * col.gap + BOARD;
}

export function layout(shelvesFor: (id: string) => number) {
  const bays: Column[] = [];
  function add(id: string, x: number, z: number, width: number, angle: number, height: number, arc?: Arc) {
    const shelves = Math.max(1, shelvesFor(id));
    const steel = /^[bch-t]/.test(id);

    const base = id.startsWith("z") ? 0.66 : PLINTH;
    bays.push({
      id,
      center: new Vector3(x, 0, z),
      width,
      depth: DEPTH,
      angle,
      height,
      shelves,
      base,
      gap: (height - base - TOP) / shelves,
      front: new Vector3(Math.sin(angle), 0, Math.cos(angle)),
      steel,
      arc,
    });
  }
  stacks.forEach((z, row) => {
    const letter = String.fromCharCode(104 + row);
    for (let i = 0; i < 3; i++) {
      const x = stackX(z) + (i - 1) * bay;
      if (letter !== "t") add(letter + (i + 1), x, z - DEPTH / 2, bay, Math.PI, 2.15);
      add(letter + (i + (letter === "t" ? 1 : 4)), x, z + DEPTH / 2, bay, 0, 2.15);
    }
  });
  const westBack = -WIDTH / 2 + 0.001;
  for (let i = 0; i < 15; i++)
    add("b" + (i + 1), westBack + DEPTH / 2, -5.8 + (i + (i >= 11 ? 1 : 0)) * 1.44, 1.44, Math.PI / 2, 2.15);
  const corner = westBack + DEPTH,
    span = (divider - corner - 0.001) / 5;
  for (let i = 0; i < 5; i++)
    add("c" + (i + 1), corner + (i + 0.5) * span, LENGTH / 2 - DEPTH / 2 - 0.001, span, Math.PI, 2.15);
  // Three full-height vent panels and two open cross aisles interrupt the long run.
  [8.965, 7.915, 5.135, 4.085, 0.515, -0.535, -1.585, -4.215, -5.265, -6.315, -9.55, -13.15].forEach((z, i) =>
    add("a" + (i + 1), divider, z, i < 10 ? 1.05 : 1, Math.PI / 2, builtIn),
  );
  // The bevels stop short of the bend. Solid corner posts close the mitres.
  const bend = Math.atan2(0.6, 0.8);
  for (let i = 0; i < 2; i++)
    add("a" + (13 + i), divider - 0.6 * (0.6 + i), -13.75 - 0.8 * (0.6 + i), 1, Math.PI / 2 + bend, builtIn);
  add("a15", -6.18, -16.564, 1.668, Math.PI / 2, builtIn);
  for (let i = 0; i < 3; i++) {
    add("z" + (4 + i), -1.4 + i, 13, 1, Math.PI, builtIn);
    add("z" + (1 + i), 1.3 + 0.6 * (0.7 + i), 13 - 0.8 * (0.7 + i), 1, -Math.PI / 2 - bend, builtIn);
  }
  for (const [index, c] of islands.entries()) {
    for (const side of [0, 1]) {
      const letter = "defg"[2 * index + side]!;
      const mid = Math.PI / 2 + side * Math.PI;
      for (const face of [1, -1] as const) {
        const r = RADIUS + (face * DEPTH) / 2;
        const step = (SWEEP - PANEL) / 3;
        for (let i = 0; i < 6; i++) {
          const phi = mid + (i < 3 ? -SWEEP : PANEL) + ((i % 3) + 0.5) * step;
          add(
            letter + (i + (face === 1 ? 1 : 7)),
            c.x + r * Math.cos(phi),
            c.z + r * Math.sin(phi),
            r * step,
            Math.PI / 2 - phi + (face === 1 ? 0 : Math.PI),
            roundHeight,
            { c, r, phi, face },
          );
        }
      }
    }
  }
  return bays;
}

// Yaw points into the public space.
const X = WIDTH / 2,
  Z = LENGTH / 2,
  east = Math.PI / 2;
export const entrance = { x: 7.45, z: 9.05, width: 1.64, yaw: -east };
// The north-east corner steps in three times. Solved from the two wide photos of it, within a few pixels.
const exitWall = 5.04,
  alcove = { west: 6.46, east: 8.63, north: -14.36, south: -12.76 };
const recess = -15.17;
export const secondExit = { x: exitWall, z: -16.45, width: 1.1, yaw: -east, hinge: 1, glass: true };
/** The desks of the study banks: two of them reach from the copier's pier to the window wall. */
const deskWidth = 1.3;
/** Beside those desks the window wall steps in to meet them, then slants back out past the long table. */
export const deskWall = { x: 5.99 + 2 * deskWidth, north: -5.1, south: -1.85, slant: -0.73 };
/** The maple panel with grey stripes that closes the step beside the alcove. */
export const stripedPanel = { x: alcove.west, z: (recess + alcove.north) / 2, width: alcove.north - recess };
/** Pairs of wall sockets in the alcove and by the tables. */
export const sockets = [
  { x: 7.44, y: 1.1, z: alcove.north, yaw: 0 },
  { x: X, y: 1.1, z: -10.12, yaw: -east },
  { x: 5.99, y: 0.73, z: -1.4, yaw: east },
];
export const doors = [
  { ...entrance, hinge: -1, glass: true },
  { x: -4.12, z: 13.23, width: 0.92, yaw: Math.PI, hinge: 1, glass: false },
  { x: -9.18, z: -9.57, width: 0.94, yaw: 0, hinge: -1, glass: false },
  { x: -X, z: -8.03, width: 1.2, yaw: east, hinge: 1, glass: true },
  secondExit,
];
export const windows = [
  ...[-3.05, -0.15, 2.72].map((x) => ({ x, z: -Z, width: 2.56, yaw: 0, tall: false })),
  ...[-8.8, -6.4, 3.22].map((z) => ({ x: X, z, width: 2.3, yaw: -east, tall: false })),
  { x: deskWall.x, z: -3.54, width: 2.3, yaw: -east, tall: false },
  { x: -2.85, z: 13.23, width: 1.28, yaw: Math.PI, tall: false },
  // Two narrow casements, each over a fixed lower light.
  { x: 6.01, z: recess, width: 0.8, yaw: 0, tall: true },
  { x: alcove.east, z: -13.93, width: 0.8, yaw: -east, tall: true },
];
// The floor the survey videos show, clockwise on the plan. Empty and unfilmed rooms lie outside it.
export const outline = [
  [-6.49, -Z],
  [exitWall, -Z],
  [exitWall, recess],
  [alcove.west, recess],
  [alcove.west, alcove.north],
  [alcove.east, alcove.north],
  [alcove.east, alcove.south],
  [X, alcove.south],
  [X, deskWall.north],
  [deskWall.x, deskWall.north],
  [deskWall.x, deskWall.south],
  [X, deskWall.slant],
  [X, 7.75],
  [entrance.x, 7.75],
  [entrance.x, 10.38],
  [3.57, 10.38],
  [1.35, 13.23],
  [divider, 13.23],
  [divider, Z],
  [-X, Z],
  [-X, -9.57],
  [divider - 0.23, -9.57],
  [divider - 0.23, -13.62],
  [-6.49, -15.62],
] as const;
// Free-standing partitions, each from one end to the other.
const partitions = [
  [divider, 11.61, divider, 13.23],
  [4.2, 7.75, entrance.x, 7.75],
  ...[...runs, [-9.57, -9.05] as const].map(([lo, hi]) => [divider - 0.23, lo, divider - 0.23, hi] as const),
] as const;
export function inside(x: number, z: number) {
  let hit = false;
  outline.forEach(([ax, az], i) => {
    const [bx, bz] = outline[(i + 1) % outline.length]!;
    if (az > z !== bz > z && x < ax + ((z - az) * (bx - ax)) / (bz - az)) hit = !hit;
  });
  return hit;
}
export const areas = [
  { name: "עמדות לימוד", x: 0.65, z: -12.95 },
  { name: "לימוד", x: 7.65, z: -5.85 },
  { name: "צילום", x: 6.8, z: 0.45 },
  { name: "מחשבים", x: 6.7, z: 5.68 },
  { name: "קבלה", x: 0.6, z: 6.25 },
  { name: "מבואה", x: -1.5, z: 10.85 },
];
export const reception = { x: 0.75, z: 7.88 };
// The last pier stands beside the exit and carries its sign.
export const exitPier = { x: entrance.x - 2.5, z: 8.08 };
export const piers = [reception, { x: 5.72, z: -1.55 }, { x: 5.55, z: -11 }, exitPier];
// Tight against the side of its pier.
export const copier = { x: 5.13, z: -1.51 };
export const study = [
  { x: X - 3, z: 3.23, w: 6, d: 1.4, oval: true },
  // One behind the other, out from the window wall.
  { x: X - 0.9, z: -8.2, w: 1.8, d: 0.9, oval: false },
  { x: X - 3.42, z: -8.2, w: 1.8, d: 0.9, oval: false },
];
export interface Carrel {
  x: number;
  z: number;
  /** Towards the chair. */
  yaw: number;
  w: number;
  d: number;
  pc?: boolean;
  /** Reference books on the shelf, at least. */
  books: number;
  /** The end panel with grey stripes: the one on the sitter's left or right. */
  end?: number;
  /** A striped back, where no second line of desks stands behind. */
  striped?: boolean;
}
export const carrels: Carrel[] = [
  ...Array.from({ length: 5 }, (_, i) => ({
    x: X - (4.5 - i) * 1.064,
    z: 7.29,
    yaw: Math.PI,
    w: 1.064,
    d: 0.8,
    pc: i < 4,
    books: i < 4 ? 8 : 3,
  })),
  // Between the copier's pier and the window wall, back to back, touching both.
  ...[0, 1].flatMap((i) =>
    [-1, 1].map((sign) => ({
      x: deskWall.x - (1.5 - i) * deskWidth,
      z: -2.2 + sign * 0.35,
      yaw: sign === 1 ? 0 : Math.PI,
      w: deskWidth,
      d: 0.7,
      books: 3,
      end: i === 0 && sign === -1 ? 1 : undefined,
    })),
  ),
  // Five lines of two desks at right angles to the north wall: two banks back to back, and a single one by the exit.
  // The middle bank stands in line with the rings.
  ...[
    [-2.3, -1],
    [-2.3, 1],
    [0.65, -1],
    [0.65, 1],
    [3.78, -1],
  ].flatMap(([spine, sign]) =>
    [0, 1].map((i) => ({
      x: spine! + sign! * 0.35,
      z: -Z + (i + 0.5) * deskWidth,
      yaw: sign! * east,
      w: deskWidth,
      d: 0.7,
      books: 0,
      end: i === 1 ? -sign! : undefined,
      striped: spine === 3.78,
    })),
  ),
];
export const chairs = [
  ...islands.flatMap(({ x, z }) =>
    Array.from({ length: 4 }, (_, i) => {
      const yaw = (2 * Math.PI * i) / 4 + Math.PI / 4;
      return { x: x + 1.23 * Math.sin(yaw), z: z + 1.23 * Math.cos(yaw), yaw, rolling: true };
    }),
  ),
  ...study.flatMap(({ x, z, d, oval }) =>
    [-1, 1].flatMap((s) =>
      // The blue tables seat two on each long side, pushed in until the backs meet the edge.
      (oval ? [-3, -2, -1, 0, 1, 2, 3] : [-0.5, 0.5]).map((i) => ({
        x: x + i * (oval ? 0.77 : 0.62),
        z: z + s * (d / 2 + (oval ? 0.24 : -0.1)),
        yaw: s > 0 ? 0 : Math.PI,
        rolling: false,
      })),
    ),
  ),
  ...carrels.map(({ x, z, d, yaw }) => ({
    x: x + (d / 2 + 0.04) * Math.sin(yaw),
    z: z + (d / 2 + 0.04) * Math.cos(yaw),
    yaw,
    rolling: false,
  })),
  ...[-1, 0, 1].map((i) => ({
    x: reception.x + 1.6 * Math.sin(i),
    z: reception.z + 1.6 * Math.cos(i),
    yaw: i,
    rolling: false,
  })),
];

// Split each wall at its door jambs so the drawing, mesh and walking grid agree.
// Outline walls face inwards. The yaw of a partition only sets its direction.
export const wallRuns = [
  ...outline.map(([ax, az], i) => [ax, az, ...outline[(i + 1) % outline.length]!, true] as const),
  ...partitions.map((run) => [...run, false] as const),
].flatMap(([ax, az, bx, bz, outer]) => {
  const length = Math.hypot(bx - ax, bz - az),
    ux = (bx - ax) / length,
    uz = (bz - az) / length;
  const cuts = doors
    .map((door) => ({
      at: (door.x - ax) * ux + (door.z - az) * uz,
      off: (door.x - ax) * uz - (door.z - az) * ux,
      ...door,
    }))
    .filter(({ at, off }) => Math.abs(off) < 1e-6 && at > 0 && at < length)
    .sort((a, b) => a.at - b.at);
  let start = 0;
  return [...cuts, { at: length, width: 0 }].map(({ at, width }) => {
    const mid = (start + at - width / 2) / 2,
      run = { x: ax + ux * mid, z: az + uz * mid, width: at - width / 2 - start, yaw: Math.atan2(-uz, ux), outer };
    start = at + width / 2;
    return run;
  });
});
