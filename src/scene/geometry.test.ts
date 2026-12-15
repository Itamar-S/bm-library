import { describe, expect, it } from "vitest";
import { findPath } from "./geometry";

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
