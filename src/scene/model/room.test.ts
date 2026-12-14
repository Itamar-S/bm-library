import { describe, expect, it } from "vitest";
import { Vector3 } from "three";
import { layout, WIDTH, LENGTH, DEPTH, RADIUS, TOP, type Column } from "./room";
import { shelfCount } from "../../lib/shelves";
import cfg from "../../../public/data/shelf_config.json";

const ids = Array.from("abcdefghijklmnopqrstz").flatMap((letter, i) => {
  const count = i < 2 ? 15 : i === 2 ? 5 : i < 7 ? 12 : letter === "t" ? 3 : 6;
  return Array.from({ length: count }, (_, j) => letter + (j + 1));
});
const columns = layout({ columns: ids, entrance: 0.955 }, (id) => shelfCount(id, cfg));
const straight = columns.filter((c) => !c.arc);
function axes(col: Column) {
  return [col.front, new Vector3(col.front.z, 0, -col.front.x)];
}
function extent(col: Column, axis: Vector3) {
  return (Math.abs(axis.dot(col.front)) * col.depth + Math.abs(axis.dot(axes(col)[1]!)) * col.width) / 2;
}
describe("library joinery", () => {
  it("keeps the plan order and fits all configured shelf openings below the cap", () => {
    expect(columns.map((c) => c.id)).toEqual(ids);
    for (const c of columns) {
      expect(c.base + c.gap * c.shelves + TOP).toBeCloseTo(c.height);
      expect(c.shelves).toBe(shelfCount(c.id, cfg));
      expect(c.gap).toBeGreaterThan(0.3);
      expect(Math.abs(c.center.x) + extent(c, new Vector3(1, 0, 0))).toBeLessThan(WIDTH / 2);
      expect(Math.abs(c.center.z) + extent(c, new Vector3(0, 0, 1))).toBeLessThan(LENGTH / 2);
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
