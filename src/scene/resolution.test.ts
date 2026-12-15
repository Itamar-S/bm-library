import { describe, expect, it } from "vitest";
import { MotionResolution } from "./resolution";

/** Slow frames it takes to step down once: the warm-up, then a run of slow ones. */
const STEP = 7;

const run = (r: MotionResolution, ms: number, frames: number) => {
  let ratio = r.ratio;
  for (let i = 0; i < frames; i++) ratio = r.moved(ms);
  return ratio;
};

describe("MotionResolution", () => {
  it("stays at the full ratio on a device that keeps up", () => {
    const r = new MotionResolution(2);
    expect(run(r, 16.7, 2000)).toBe(2);
    expect(run(new MotionResolution(1.75), 8.3, 2000)).toBe(1.75);
  });

  it("steps down while frames are slow, and stops at the floor", () => {
    const r = new MotionResolution(1.75);
    expect(run(r, 33, STEP)).toBeCloseTo(1.75 * 0.85);
    expect(run(r, 33, 400)).toBeCloseTo(0.875);
    expect(run(new MotionResolution(1), 50, 400)).toBe(0.75);
    expect(run(new MotionResolution(3, 1), 50, 400)).toBe(1.5);
  });

  it("ignores the hitch of the first frames after a change", () => {
    const r = new MotionResolution(2);
    r.moved(200);
    r.moved(120);
    r.moved(90);
    expect(run(r, 16.7, 30)).toBe(2);
  });

  it("lets a single hitch in mid-motion pass", () => {
    const r = new MotionResolution(2);
    run(r, 16.7, 30);
    r.moved(120);
    expect(run(r, 16.7, 30)).toBe(2);
  });

  it("starts the next motion from the ratio the last one ended on", () => {
    const r = new MotionResolution(2);
    const low = run(r, 40, STEP);
    expect(low).toBeLessThan(2);
    r.rest();
    expect(r.ratio).toBe(low);
    expect(run(r, 16.7, 5)).toBe(low);
  });

  it("tries a sharper picture after a good stretch, and waits longer once that fails", () => {
    const r = new MotionResolution(2);
    const low = run(r, 30, STEP);
    const tries = () => {
      let frames = 0;
      while (r.moved(16.7) === low) frames++;
      run(r, 30, STEP); // too slow again: back down
      expect(r.ratio).toBe(low);
      return frames;
    };
    const first = tries();
    const second = tries();
    expect(first).toBeGreaterThan(60);
    expect(second).toBeGreaterThan(first * 1.8);
  });
});
