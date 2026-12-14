import { describe, expect, it } from "vitest";
import { Vector3 } from "three";
import { doors, wallRuns, windows, layout, inside, DEPTH, RADIUS, TOP, type Column } from "./room";
import { floorPlan } from "../plan";
import legacy from "../../../public/data/library_map.svg?raw";
import { shelfCount } from "../../lib/shelves";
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
