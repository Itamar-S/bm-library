import { Vector3 } from "three";
import type { Plan } from "../plan";

// Metres, with +Z towards the lobby and +X towards the entrance.
// SVG symbols give catalogue order, but their outlines include circulation space.
export const WIDTH = 16.8,
  LENGTH = 34.8,
  CEILING = 3.1;
const PLINTH = 0.08;
export const BOARD = 0.022,
  TOP = 0.035,
  DEPTH = 0.33;
export const RADIUS = 2.65,
  SWEEP = 1.3,
  PANEL = 0.17;
export const islands = [new Vector3(2.15, 0, 0.35), new Vector3(2.15, 0, -8.75)];
export const study = [new Vector3(-0.6, 0, -14.8), new Vector3(4.1, 0, -14.8)];
export const stacks = [15.35, 13.65, 11.95, 9.15, 7.4, 5.65, 3.9, 0.7, -1.1, -2.9, -4.7, -6.5, -9.5];
export const vents = [6.9, -1.3, -11.35];
export const divider = -3.36;
export const stackX = -5.55;
export const bay = 0.98;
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
  double: boolean;
  base: number;
}

export function layout(plan: Plan, shelvesFor: (id: string) => number) {
  const bays = new Map<string, Column>();
  function add(id: string, x: number, z: number, width: number, angle: number, height: number, arc?: Arc) {
    const shelves = Math.max(1, shelvesFor(id));
    const steel = /^[bch-t]/.test(id);
    const double = id.startsWith("z");
    const base = /^a1[345]$/.test(id) ? 0.66 : PLINTH;
    bays.set(id, {
      id,
      center: new Vector3(x, 0, z),
      width,
      depth: double ? 2 * DEPTH : DEPTH,
      angle,
      height,
      shelves,
      base,
      gap: (height - base - TOP) / shelves,
      front: new Vector3(Math.sin(angle), 0, Math.cos(angle)),
      steel,
      double,
      arc,
    });
  }
  stacks.forEach((z, row) => {
    const letter = String.fromCharCode(104 + row);
    for (let i = 0; i < 3; i++) {
      const x = stackX + (i - 1) * bay;
      if (letter !== "t") add(letter + (i + 1), x, z - DEPTH / 2, bay, Math.PI, 2.15);
      add(letter + (i + (letter === "t" ? 1 : 4)), x, z + DEPTH / 2, bay, 0, 2.15);
    }
  });
  for (let i = 0; i < 15; i++)
    add("b" + (i + 1), -8.21, -5.8 + (i + (i >= 11 ? 1 : 0)) * 1.44, 1.44, Math.PI / 2, 2.15);
  for (let i = 0; i < 5; i++) add("c" + (i + 1), -7.52 + i * 0.93, 17.21, 0.93, Math.PI, 2.15);
  // Three full-height vent panels and two open cross aisles interrupt the long run.
  [9.15, 8.15, 5.65, 4.65, 1.95, 0.95, -0.05, -2.55, -3.55, -4.55, -9.55, -13.15].forEach((z, i) =>
    add("a" + (i + 1), divider, z, 1, Math.PI / 2, builtIn),
  );
  // The bevels stop short of the bend. Solid corner posts close the mitres.
  const bend = Math.atan2(0.6, 0.8);
  for (let i = 0; i < 2; i++)
    add("a" + (13 + i), divider - 0.6 * (0.6 + i), -13.75 - 0.8 * (0.6 + i), 1, Math.PI / 2 + bend, builtIn);
  add("a15", -4.68, -16.42, 1.38, Math.PI / 2, builtIn);
  for (let i = 0; i < 3; i++) {
    add("z" + (4 + i), 0.1 + i, 12, 1, 0, builtIn);
    add("z" + (1 + i), 2.8 + 0.6 * (0.7 + i), 12 - 0.8 * (0.7 + i), 1, Math.PI / 2 - bend, builtIn);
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
  return plan.columns.map((id) => {
    const col = bays.get(id);
    if (!col) throw new Error(`Unmapped library bay ${id}`);
    return col;
  });
}
