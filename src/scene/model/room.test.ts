import { describe, expect, it } from "vitest";
import { Vector3 } from "three";
import {
  stacks,
  endPanel,
  wallDepth,
  LENGTH,
  WIDTH,
  carrels,
  chairs,
  copier,
  entrance,
  piers,
  reception,
  runs,
  secondExit,
  vents,
  study,
  doors,
  wallRuns,
  windows,
  layout,
  islands,
  shelfBottom,
  BOARD,
  inside,
  DEPTH,
  RADIUS,
  TOP,
  type Column,
} from "./room";
import { floorPlan } from "../plan";
import legacy from "../../../public/data/library_map.svg?raw";
import { FALLBACK_SHELF_CONFIG, findLocations, shelfCount } from "../../lib/shelves";
import { locHtml } from "../../app/render";
import cfg from "../../../public/data/shelf_config.json";

const ids = Array.from(legacy.matchAll(/ id="([a-z]\d+)"/g), (m) => m[1]!);
const columns = layout((id) => shelfCount(id, cfg));
const straight = columns.filter((c) => !c.arc);
function axes(col: Column) {
  return [col.front, new Vector3(col.front.z, 0, -col.front.x)];
}
function extent(col: Column, axis: Vector3) {
  return (Math.abs(axis.dot(col.front)) * col.depth + Math.abs(axis.dot(axes(col)[1]!)) * col.width) / 2;
}
describe("library joinery", () => {
  it("puts 350.48 on the third and lowest of F1's three shelves", () => {
    const col = columns.find((c) => c.id === "f1")!;
    expect(col.shelves).toBe(3);
    expect(shelfCount("F1", FALLBACK_SHELF_CONFIG)).toBe(col.shelves);
    const { hits } = findLocations(
      [{ col: "f1", shelf: 3, start: "350.41", end: "350.49", sVol: 0, eVol: 0 }],
      "350.48",
      3,
    );
    expect(hits).toEqual([{ col: "f1", shelf: 3, vols: [1, 2, 3] }]);
    expect(shelfBottom(col, hits[0]!.shelf)).toBeCloseTo(col.base + BOARD);
    const card = locHtml(hits, [], (id) => shelfCount(id, cfg), ["ראשונים"]);
    expect(card).toContain("מדף 3 מלמעלה");
    expect(card).toContain('<i class=""></i><i class=""></i><i class="on"></i>');
  });
  it("numbers D3 from the opening under the cap down to the plinth", () => {
    const col = columns.find((c) => c.id === "d3")!;
    expect(col.shelves).toBe(4);
    expect(shelfBottom(col, 1) + col.gap - BOARD).toBeCloseTo(col.height - TOP);
    expect(shelfBottom(col, 4)).toBeCloseTo(col.base + BOARD);
    for (let n = 1; n < 4; n++) expect(shelfBottom(col, n) - shelfBottom(col, n + 1)).toBeCloseTo(col.gap);
  });
  it("fits stack end panels against the divider while leaving the B aisle open", () => {
    const west = columns.find((c) => c.id === "b1")!;
    for (const [i, z] of stacks.entries()) {
      const row = straight.filter((c) => c.id.startsWith(String.fromCharCode(104 + i)));
      const left = Math.min(...row.map((c) => c.center.x - c.width / 2)) - endPanel;
      expect(left - west.center.x - DEPTH / 2).toBeGreaterThan(1);
      const right = Math.max(...row.map((c) => c.center.x + c.width / 2)) + endPanel;
      expect(
        wallRuns.some(
          (w) =>
            Math.abs(Math.cos(w.yaw)) < 1e-6 &&
            Math.abs(w.z - z) <= w.width / 2 + 1e-6 &&
            Math.abs(right - w.x + (w.outer ? 0 : wallDepth / 2)) < 1e-6,
        ),
      ).toBe(true);
    }
  });
  it("ends the shelves of both long A runs where the wall behind them ends", () => {
    for (const [i, ids] of [
      ["a1", "a4"],
      ["a5", "a10"],
    ].entries()) {
      const [first, last] = ids.map((id) => columns.find((c) => c.id === id)!);
      const [lo, hi] = runs[i]!;
      expect(first!.center.z + first!.width / 2).toBeCloseTo(hi);
      expect(last!.center.z - last!.width / 2).toBeCloseTo(lo);
      // Shelves and vent panels fill the run without a gap or an overlap.
      const parts = [
        ...columns.filter((c) => c.id[0] === "a").map((c) => ({ z: c.center.z, w: c.width })),
        ...vents,
      ].filter(({ z }) => z > lo && z < hi);
      expect(parts.reduce((sum, { w }) => sum + w, 0)).toBeCloseTo(hi - lo);
    }
    // Neither run leaves bare wall past the end panels of the stacks it backs, on either side.
    for (const [lo, hi] of runs) {
      const backed = stacks.filter((z) => z > lo && z < hi);
      expect(Math.max(...backed) + DEPTH + 0.01).toBeCloseTo(hi);
      expect(Math.min(...backed) - DEPTH - 0.01).toBeCloseTo(lo);
    }
  });
  it("puts the second exit in the inside corner, on the wall square to the window wall", () => {
    const wall = wallRuns.filter((w) => w.outer && Math.abs(w.x - secondExit.x) < 1e-6 && w.yaw === secondExit.yaw);
    expect(wall).toHaveLength(2);
    expect(Math.min(...wall.map((w) => w.z - w.width / 2))).toBeCloseTo(-LENGTH / 2);
    expect(secondExit.z - secondExit.width / 2 + LENGTH / 2).toBeLessThan(0.5);
    expect(inside(secondExit.x - 0.5, secondExit.z)).toBe(true);
    expect(inside(secondExit.x + 0.5, secondExit.z)).toBe(false);
  });
  it("hangs every window on a wall", () => {
    for (const { x, z, width, yaw } of windows)
      expect(
        wallRuns.some((w) => {
          const along = (x - w.x) * Math.cos(yaw) - (z - w.z) * Math.sin(yaw),
            off = (x - w.x) * Math.sin(yaw) + (z - w.z) * Math.cos(yaw);
          return (
            Math.abs(Math.sin(w.yaw - yaw)) < 1e-6 && Math.abs(off) < 1e-6 && Math.abs(along) + width / 2 <= w.width / 2
          );
        }),
        x + ", " + z,
      ).toBe(true);
  });
  it("stands five lines of two desks at right angles to the north wall, with room to walk between them", () => {
    const north = carrels.filter((c) => c.z < -12);
    const lines = [...new Set(north.map((c) => c.x))].sort((a, b) => a - b);
    expect(lines).toHaveLength(5);
    for (const x of lines) {
      const line = north.filter((c) => c.x === x);
      expect(line).toHaveLength(2);
      expect(line.filter((c) => c.end)).toHaveLength(1);
      expect(Math.min(...line.map((c) => c.z - c.w / 2))).toBeCloseTo(-LENGTH / 2);
      for (const c of line) expect(Math.abs(Math.sin(c.yaw))).toBeCloseTo(1);
    }
    // A little right of the middle between the shelves and the exit wall.
    const right = lines[4]! + 0.35,
      centre = (lines[0]! - 0.35 + right) / 2,
      shelves = columns.find((c) => c.id === "a15")!;
    const middle = (shelves.center.x + DEPTH / 2 + secondExit.x) / 2;
    expect(centre - middle).toBeGreaterThan(0);
    expect(centre - middle).toBeLessThan(1);
    expect(secondExit.x - right).toBeGreaterThan(1.2);
    // Back to back in pairs, the last one on its own.
    const gaps = lines.slice(1).map((x, i) => x - lines[i]! - 0.7);
    for (const i of [0, 2]) expect(gaps[i]).toBeCloseTo(0);
    for (const i of [1, 3]) expect(gaps[i]).toBeGreaterThan(1.4);
  });
  it("seats a straight chair at every desk and table", () => {
    for (const { x, z, yaw, d } of carrels)
      expect(
        chairs.filter(
          (c) =>
            c.yaw === yaw &&
            !c.rolling &&
            Math.hypot(c.x - x, c.z - z) < d / 2 + 0.2 &&
            (c.x - x) * Math.sin(yaw) + (c.z - z) * Math.cos(yaw) > d / 2,
        ),
      ).toHaveLength(1);
    expect(study.filter((t) => !t.oval)).toHaveLength(2);
    for (const t of study) {
      const seats = chairs.filter((c) => Math.abs(c.x - t.x) < t.w / 2 && Math.abs(c.z - t.z) < t.d / 2 + 0.5);
      expect(seats).toHaveLength(t.oval ? 14 : 4);
      for (const c of seats) expect(c.yaw).toBe(c.z > t.z ? 0 : Math.PI);
      for (const side of [-1, 1])
        expect(seats.filter((c) => Math.sign(c.z - t.z) === side)).toHaveLength(seats.length / 2);
    }
  });
  it("stands the two blue tables in one line out from the window wall, south of the column", () => {
    const [near, far] = study.filter((t) => !t.oval);
    expect(near!.z).toBe(far!.z);
    const gap = near!.x - near!.w / 2 - (far!.x + far!.w / 2);
    expect(gap).toBeGreaterThan(0.5);
    expect(gap).toBeLessThan(1);
    for (const t of [near!, far!]) expect(t.z - t.d / 2).toBeGreaterThan(piers[2]!.z + 1);
  });
  it("fits the table ends and the computer bench against the window wall", () => {
    for (const table of study.slice(0, 2)) expect(table.x + table.w / 2).toBeCloseTo(WIDTH / 2);
    expect(Math.max(...carrels.filter((c) => c.z > 5).map((c) => c.x + c.w / 2))).toBeCloseTo(WIDTH / 2);
  });
  it("leaves no gap between the copier, its pier, the two desks a side and the window wall", () => {
    const pier = piers[1]!;
    const desks = carrels.filter((c) => Math.abs(c.z - pier.z) < 1.5);
    expect(desks).toHaveLength(4);
    expect(Math.min(...desks.map((c) => c.x - c.w / 2))).toBeCloseTo(pier.x + 0.27);
    expect(Math.max(...desks.map((c) => c.z + c.d / 2))).toBeGreaterThan(pier.z - 0.2);
    const end = Math.max(...desks.map((c) => c.x + c.w / 2));
    for (const { z } of desks) {
      expect(inside(end - 0.01, z)).toBe(true);
      expect(inside(end + 0.01, z)).toBe(false);
    }
    expect(copier.x + 0.32).toBeCloseTo(pier.x - 0.27);
  });
  it("faces the island and reception chairs toward their curved desks", () => {
    for (const center of [...islands, reception]) {
      const seats = chairs.filter((c) => Math.hypot(c.x - center.x, c.z - center.z) < RADIUS - DEPTH);
      expect(seats).toHaveLength(center === reception ? 3 : 4);
      for (const c of seats) {
        const distance = Math.hypot(c.x - center.x, c.z - center.z);
        expect(c.x - distance * Math.sin(c.yaw)).toBeCloseTo(center.x);
        expect(c.z - distance * Math.cos(c.yaw)).toBeCloseTo(center.z);
      }
    }
  });
  it("draws every saved mapping target exactly once", () => {
    const plan = floorPlan((id) => shelfCount(id, cfg));
    const targets = Array.from(plan.matchAll(/ id="([a-z]\d+)"/g), (m) => m[1]!);
    expect(targets).toHaveLength(164);
    expect(targets.sort()).toEqual(ids.toSorted());
    for (const id of ids) expect(plan).toContain(`>${id.toUpperCase()}</text>`);
  });
  it("leaves every doorway open between two wall ends", () => {
    const ends = wallRuns.flatMap(({ x, z, width, yaw }) =>
      [-1, 1].map((sign) => ({
        x: x + ((sign * width) / 2) * Math.cos(yaw),
        z: z - ((sign * width) / 2) * Math.sin(yaw),
      })),
    );
    for (const { x, z, width, yaw } of doors) {
      for (const sign of [-1, 1]) {
        const atX = x + ((sign * width) / 2) * Math.cos(yaw),
          atZ = z - ((sign * width) / 2) * Math.sin(yaw);
        expect(ends.some((p) => Math.hypot(p.x - atX, p.z - atZ) < 0.001)).toBe(true);
      }
      expect(windows.some((p) => p.yaw === yaw && Math.hypot(p.x - x, p.z - z) < (p.width + width) / 2)).toBe(false);
    }
  });
  it("keeps the catalogue IDs and fits all configured shelf openings below the cap", () => {
    expect(columns.map((c) => c.id).sort()).toEqual(ids.toSorted());
    for (const c of columns) {
      expect(c.base + c.gap * c.shelves + TOP).toBeCloseTo(c.height);
      expect(c.shelves).toBe(shelfCount(c.id, cfg));
      expect(c.gap).toBeGreaterThan(0.3);
    }
  });
  it("keeps every bay and the standing room in front of it inside the cut outline", () => {
    for (const c of columns)
      for (const reach of [-c.depth / 2 + 0.01, c.depth / 2 + 0.5]) {
        const { x, z } = c.center.clone().addScaledVector(c.front, reach);
        expect(inside(x, z), c.id).toBe(true);
      }
  });
  it("keeps all four corners of each straight bay inside the walls", () => {
    for (const c of straight)
      for (const side of [-1, 1])
        for (const face of [-1, 1]) {
          const corner = c.center
            .clone()
            .addScaledVector(axes(c)[1]!, (side * c.width) / 2)
            .addScaledVector(c.front, (face * c.depth) / 2);
          expect(inside(corner.x, corner.z), c.id).toBe(true);
        }
  });
  it("keeps furniture and piers clear of the bookcases", () => {
    const furniture = [
      ...study,
      ...carrels.map((c) => (Math.abs(Math.sin(c.yaw)) > 0.5 ? { ...c, w: c.d, d: c.w } : c)),
      ...piers.map((p) => ({ ...p, w: 0.54, d: 0.54 })),
      ...chairs.map((c) => ({ ...c, w: 0.6, d: 0.6 })),
      { ...copier, w: 0.78, d: 0.72 },
      { x: reception.x, z: reception.z + 0.39, w: 2.96, d: 1.74 },
    ];
    for (const { x, z, w, d } of furniture)
      for (const c of columns) {
        const delta = new Vector3(x, 0, z).sub(c.center);
        const apart = [...axes(c), new Vector3(1, 0, 0), new Vector3(0, 0, 1)].some(
          (axis) => Math.abs(delta.dot(axis)) >= extent(c, axis) + (w * Math.abs(axis.x) + d * Math.abs(axis.z)) / 2,
        );
        expect(apart, c.id + " near " + x + ", " + z).toBe(true);
      }
  });
  it("recesses the entrance while preserving the passage to reception", () => {
    expect(inside(entrance.x + 0.1, entrance.z)).toBe(false);
    expect(inside(entrance.x + 0.1, 6)).toBe(true);
    for (let x = reception.x + 1.6; x < entrance.x; x += 0.1) expect(inside(x, entrance.z)).toBe(true);
  });
  it("keeps straight bays disjoint including both faces and angled corners", () => {
    for (const [i, a] of straight.entries())
      for (const b of straight.slice(i + 1)) {
        const delta = b.center.clone().sub(a.center);
        const apart = [...axes(a), ...axes(b)].some(
          (axis) => Math.abs(delta.dot(axis)) >= extent(a, axis) + extent(b, axis) - 1e-6,
        );
        expect(apart, a.id + " / " + b.id).toBe(true);
      }
  });
  it("joins the inner and outer ring backs with three adjacent bays on each side of the centre panel", () => {
    for (const c of columns) {
      if (!c.arc) continue;
      const { r, face, phi, c: center } = c.arc;
      expect(r - (face * DEPTH) / 2).toBeCloseTo(RADIUS);
      expect(
        c.center
          .clone()
          .addScaledVector(c.front, -DEPTH / 2)
          .distanceTo(center),
      ).toBeCloseTo(RADIUS);
      const i = Number(c.id.slice(1));
      if (i % 3 === 0) continue;
      const next = columns.find((other) => other.id === c.id[0]! + (i + 1))!;
      expect(phi + c.width / (2 * r)).toBeCloseTo(next.arc!.phi - next.width / (2 * r));
    }
  });
});
