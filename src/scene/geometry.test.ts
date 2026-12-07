import { describe, expect, it } from "vitest";
import { circleCenter, findPath, minAreaRect } from "./geometry";

describe("minAreaRect", () => {
  it("keeps an axis-aligned shelf as is", () => {
    const r = minAreaRect([
      { x: 304, y: 1675 },
      { x: 344, y: 1675 },
      { x: 344, y: 1739 },
      { x: 304, y: 1739 },
    ]);
    expect(r.cx).toBeCloseTo(324);
    expect(r.cy).toBeCloseTo(1707);
    expect(r.width).toBeCloseTo(64);
    expect(r.depth).toBeCloseTo(40);
    expect(Math.abs(r.uy)).toBeCloseTo(1);
  });

  it("finds the long side of a rotated rectangle", () => {
    const a = Math.PI / 6,
      w = 90,
      d = 45;
    const ux = Math.cos(a),
      uy = Math.sin(a);
    const pts = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([s, t]) => ({
      x: 100 + ((s! * w) / 2) * ux - ((t! * d) / 2) * uy,
      y: 200 + ((s! * w) / 2) * uy + ((t! * d) / 2) * ux,
    }));
    const r = minAreaRect(pts);
    expect(r.width).toBeCloseTo(w);
    expect(r.depth).toBeCloseTo(d);
    expect(Math.abs(r.ux * ux + r.uy * uy)).toBeCloseTo(1);
  });
});

describe("circleCenter", () => {
  it("finds the centre of a half ring of shelves", () => {
    const pts = Array.from({ length: 6 }, (_, i) => {
      const a = (i / 5) * Math.PI; // half circle only, like one reading area
      return { x: 668.5 + 160 * Math.cos(a), y: 1188.7 + 160 * Math.sin(a) };
    });
    const c = circleCenter(pts)!;
    expect(c.x).toBeCloseTo(668.5);
    expect(c.y).toBeCloseTo(1188.7);
  });
});

describe("findPath", () => {
  it("walks around a wall and keeps only the corners", () => {
    // 7 x 5 grid with a wall at i = 3 from j = 0 to 3: the way round is under it
    const blocked = new Uint8Array(35);
    for (let j = 0; j < 4; j++) blocked[j * 7 + 3] = 1;
    const path = findPath(blocked, 7, 5, [0, 0], [6, 0])!;
    expect(path[0]).toEqual([0, 0]);
    expect(path.at(-1)).toEqual([6, 0]);
    expect(path.length).toBeLessThan(6);
    expect(path.some(([, j]) => j === 4)).toBe(true);
  });

  it("returns null when walled in", () => {
    const blocked = new Uint8Array(9);
    for (let j = 0; j < 3; j++) blocked[j * 3 + 1] = 1;
    expect(findPath(blocked, 3, 3, [0, 0], [2, 0])).toBeNull();
  });
});
