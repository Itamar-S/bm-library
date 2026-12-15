import { describe, expect, it } from "vitest";
import {
  BASE_FOV,
  PLAN_FOV,
  clearAhead,
  columnDistance,
  columnGesture,
  cutWeight,
  exploreFov,
  halfTan,
  lensZoom,
  nextView,
  type NavMode,
  FLOOR_Y,
  MIN_RADIUS,
  PIVOT_Y,
  exitDistance,
  fitDistance,
  liftOver,
  pivotDistance,
  sightline,
  tiltBand,
  tiltStep,
  wheelInput,
  wheelFactor,
  yawStep,
  zoomDistance,
} from "./nav-math";

describe("wheelInput", () => {
  it("pans with fine, diagonal and horizontal pixel deltas", () => {
    for (const [dx, dy] of [
      [0, 3],
      [0, -0.5],
      [4, 112],
      [-100, 0],
    ] as const)
      expect(wheelInput(dx, dy, 0, false)).toBe("pan");
  });
  it("keeps accelerated swipes together but recognizes discrete notches", () => {
    expect(wheelInput(0, 113, 0, false, true)).toBe("pan");
    for (const dy of [100, -120, 200]) expect(wheelInput(0, dy, 0, false)).toBe("wheel");
    expect(wheelInput(0, 3, 1, false)).toBe("wheel");
    expect(wheelInput(0, -1, 2, false)).toBe("wheel");
  });
  it("prioritizes pinch even during a swipe", () => {
    expect(wheelInput(1, -2, 0, true, true)).toBe("pinch");
  });
});

describe("wheelFactor", () => {
  it("gives a mouse notch the same travel in pixel and line mode", () => {
    expect(wheelFactor(100, 0, false)).toBeCloseTo(wheelFactor(3, 1, false), 2);
  });
  it("zooms in for negative deltas and out for positive, symmetrically", () => {
    expect(wheelFactor(-100, 0, false)).toBeLessThan(1);
    expect(wheelFactor(-100, 0, false) * wheelFactor(100, 0, false)).toBeCloseTo(1);
  });
  it("amplifies the tiny deltas of a trackpad pinch", () => {
    expect(wheelFactor(-5, 0, true)).toBeLessThan(wheelFactor(-5, 0, false));
  });
  it("caps one event, whatever the device reports", () => {
    expect(wheelFactor(1e6, 0, false)).toBe(wheelFactor(240, 0, false));
    expect(wheelFactor(-50, 2, true)).toBe(wheelFactor(-240, 0, false));
  });
  it("leaves the view alone for a zero delta", () => {
    expect(wheelFactor(0, 0, true)).toBe(1);
  });
});

describe("zoomDistance", () => {
  it("lands on the limit instead of dropping the step", () => {
    expect(zoomDistance(1, 0.1, 0.5, 60)).toBe(0.5);
    expect(zoomDistance(50, 4, 0.5, 60)).toBe(60);
  });
  it("never pushes a camera that is already past a limit, but lets it come back", () => {
    expect(zoomDistance(0.3, 0.5, 0.5, 60)).toBe(0.3);
    expect(zoomDistance(0.3, 2, 0.5, 60)).toBeCloseTo(0.6);
    expect(zoomDistance(90, 2, 0.5, 60)).toBe(90);
    expect(zoomDistance(90, 0.5, 0.5, 60)).toBe(45);
  });
});

describe("tilt", () => {
  it("faces the books up close and looks down from afar", () => {
    const [nearLo, nearHi] = tiltBand(1);
    const [farLo, farHi] = tiltBand(60);
    expect(nearLo).toBeGreaterThan(1.2);
    expect(farHi).toBeLessThan(1.1);
    expect(nearLo).toBeLessThan(nearHi);
    expect(farLo).toBeLessThan(farHi);
  });
  it("leaves a view inside the band alone", () => {
    expect(tiltStep(1.0, 8, 0.8)).toBe(0);
  });
  it("shares the correction out over the zoom", () => {
    const step = tiltStep(0.2, 1, 0.85);
    expect(step).toBeGreaterThan(0);
    expect(step).toBeLessThan(0.25);
    expect(tiltStep(1.5, 60, 1.17)).toBeLessThan(0);
    expect(tiltStep(0.2, 1, 1)).toBe(0);
  });
});

describe("yawStep", () => {
  it("turns towards the shelves while zooming in close, the short way round", () => {
    expect(yawStep(0, 0.5, 1.5, 0.85)).toBeGreaterThan(0);
    expect(yawStep(3, -3, 1.5, 0.85)).toBeGreaterThan(0);
    expect(yawStep(0.5, 0, 1.5, 0.85)).toBeLessThan(0);
  });
  it("never overshoots", () => {
    expect(yawStep(0, 0.01, 1, 0.2)).toBeCloseTo(0.01);
  });
  it("leaves the heading alone when zooming out or still far away", () => {
    expect(yawStep(0, 0.5, 1.5, 1.2)).toBe(0);
    expect(yawStep(0, 0.5, 20, 0.85)).toBe(0);
  });
});

describe("pivotDistance", () => {
  it("reaches the shelf-height plane when looking down from above it", () => {
    const r = pivotDistance(11.1, -0.5, 3, 100);
    expect(11.1 - 0.5 * r).toBeCloseTo(PIVOT_Y);
  });
  it("keeps the orbit point above the floor when the camera is below shelf height", () => {
    const r = pivotDistance(0.6, -0.5, 5, 100);
    expect(0.6 - 0.5 * r).toBeGreaterThanOrEqual(FLOOR_Y - 1e-9);
  });
  it("keeps the old radius when looking level or up, inside its limits", () => {
    expect(pivotDistance(1.5, 0, 4, 100)).toBe(4);
    expect(pivotDistance(1.5, 0.3, 400, 100)).toBe(100);
    expect(pivotDistance(1.5, 0.3, 0, 100)).toBe(MIN_RADIUS);
  });
});

describe("exitDistance", () => {
  const box = { min: { x: -10, z: -20 }, max: { x: 10, z: 20 } };
  it("measures to the wall the ray reaches first", () => {
    expect(exitDistance(0, 0, 1, 0, box)).toBe(10);
    expect(exitDistance(8, 0, Math.SQRT1_2, Math.SQRT1_2, box)).toBeCloseTo(2 * Math.SQRT2);
    expect(exitDistance(0, 5, 0, -1, box)).toBe(25);
  });
  it("measures through the room from outside it", () => {
    expect(exitDistance(15, 0, -1, 0, box)).toBe(25);
  });
  it("is endless for a ray that misses the room or goes nowhere", () => {
    expect(exitDistance(15, 0, 1, 0, box)).toBe(Infinity);
    expect(exitDistance(15, 0, 0, 1, box)).toBe(Infinity);
    expect(exitDistance(0, 0, 0, 0, box)).toBe(Infinity);
  });
});

describe("fitDistance", () => {
  it("backs off until the widest point touches the edge of the view", () => {
    const d = fitDistance(
      [
        { x: -10, y: 0, z: 0 },
        { x: 10, y: 0, z: 0 },
      ],
      0.5,
      1,
    );
    expect(d).toBeCloseTo(20);
  });
  it("gives points nearer the camera more room", () => {
    expect(fitDistance([{ x: 0, y: 2, z: 5 }], 1, 1)).toBeCloseTo(7);
  });
});

describe("liftOver", () => {
  const solid = { x: 0, z: 0, cos: 1, sin: 0, hw: 1, hd: 0.2, top: 2.5 };
  it("clears the top of a case the camera is inside", () => {
    expect(liftOver(0.5, 0, [solid])).toBe(2.5);
    expect(liftOver(1.1, 0.25, [solid])).toBe(2.5);
  });
  it("is zero in the aisle and rises smoothly towards the case", () => {
    expect(liftOver(0, 0.7, [solid])).toBe(0);
    const a = liftOver(0, 0.5, [solid]);
    const b = liftOver(0, 0.4, [solid]);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    expect(b).toBeLessThan(2.5);
  });
  it("follows a turned case", () => {
    const turned = { ...solid, cos: Math.cos(Math.PI / 2), sin: Math.sin(Math.PI / 2) };
    expect(liftOver(0, 0.9, [turned])).toBe(2.5);
    expect(liftOver(0.9, 0, [turned])).toBe(0);
  });
});

describe("sightline", () => {
  // a table 2 m in front of the shelf, 1 m deep, 1.3 m high
  const table = { x: 0, z: 2.5, cos: 1, sin: 0, hw: 1, hd: 0.5, top: 1.3 };
  it("is clear when nothing stands in the way", () => {
    expect(sightline(0, 1, 0, 0, 1, 1.5, [table])).toBe(1.5);
    expect(sightline(0, 1, 0, 1, 0, 6, [table])).toBe(6);
  });
  it("tells how far the floor is free", () => {
    const free = sightline(0, 0.3, 0, 0, 1, 4, [table]);
    expect(free).toBeGreaterThan(1.8);
    expect(free).toBeLessThan(2.1);
  });
  it("ignores what is lower than the point looked at", () => {
    expect(sightline(0, 1.6, 0, 0, 1, 4, [table])).toBe(4);
  });
});

describe("clearAhead", () => {
  const col = { center: { x: 0, z: 0 }, front: { x: 0, z: 1 }, width: 1, depth: 0.33, height: 2.15 };
  const desk = { x: 0, z: 1.6, cos: 1, sin: 0, hw: 0.8, hd: 0.4, top: 1.5 };
  const open = () => true;
  it("has the whole way free with nothing in front", () => {
    expect(clearAhead(col, 3, [], open)).toBe(3);
    expect(clearAhead(col, 3, [{ ...desk, z: -1.6 }], open)).toBe(3);
  });
  it("ends short of a desk, so that all of the desk is cut away and none of the case", () => {
    const room = clearAhead(col, 3, [desk], open);
    expect(room).toBeLessThanOrEqual(desk.z - desk.hd);
    expect(room).toBeGreaterThan(col.depth / 2 + 0.3);
    // right up against the shelves
    expect(clearAhead(col, 3, [{ ...desk, z: 0.7 }], open)).toBeGreaterThan(col.depth / 2 + 0.3);
  });
  it("sees a desk that only covers the next case, but not that case itself", () => {
    expect(clearAhead(col, 3, [{ ...desk, x: 2.5 }], open)).toBeLessThanOrEqual(1.2);
    expect(clearAhead(col, 3, [{ ...desk, x: 1, z: 0, hw: 0.5, hd: 0.165, top: 2.45 }], open)).toBe(3);
  });
  it("ends at a wall", () => {
    expect(clearAhead(col, 3, [], (_, z) => z < 2)).toBeLessThanOrEqual(2);
  });
  it("works whichever way the case faces", () => {
    const east = { ...col, front: { x: 1, z: 0 } };
    const turned = { ...desk, x: 1.6, z: 0, hw: 0.4, hd: 0.8 };
    expect(clearAhead(east, 3, [turned], open)).toBeCloseTo(clearAhead(col, 3, [desk], open));
  });
});

describe("views", () => {
  it("cycles overview, explore, plan and back", () => {
    const seen: NavMode[] = ["overview"];
    for (let i = 0; i < 3; i++) seen.push(nextView(seen.at(-1)!));
    expect(seen).toEqual(["overview", "explore", "plan", "overview"]);
  });
});

describe("lens", () => {
  const fovAt = (zoom: number) => (2 * Math.atan(halfTan(BASE_FOV) / zoom) * 180) / Math.PI;
  it("turns a field of view into the zoom that gives it", () => {
    expect(lensZoom(BASE_FOV)).toBe(1);
    for (const fov of [PLAN_FOV, 47, 56]) expect(fovAt(lensZoom(fov))).toBeCloseTo(fov);
  });
  it("stays natural among the shelves, a little wider only on a tall phone", () => {
    for (const [w, h] of [
      [1280, 800],
      [1920, 1080],
      [844, 390],
      [760, 1000],
    ] as const)
      expect(exploreFov(w / h)).toBe(47);
    for (const aspect of [390 / 760, 320 / 640]) expect(exploreFov(aspect)).toBeLessThanOrEqual(56);
  });
});

describe("columnDistance", () => {
  it("shows the whole case with a margin, whichever side is the tighter fit", () => {
    for (const [tanX, tanY] of [
      [0.7, 0.43],
      [0.2, 0.28],
    ] as const) {
      const d = columnDistance(1, 2.15, tanX, tanY);
      const filled = Math.max(0.5 / (d * tanX), 1.075 / (d * tanY));
      expect(filled).toBeCloseTo(0.84);
    }
  });
});

describe("cutWeight", () => {
  it("cuts away what is in between only for a view square to the case", () => {
    expect(cutWeight(1, 0, 0)).toBe(1);
    expect(cutWeight(1, -2, 1)).toBe(1); // zooming in, or over to the next case
    expect(cutWeight(0.85, 0, 0)).toBe(0);
    expect(cutWeight(1, 2, 0)).toBe(0);
    expect(cutWeight(1, 0, 5)).toBe(0);
  });
});

describe("column gestures", () => {
  const down = { x: 100, y: 150, t: 100 };
  const up = { x: 102, y: 151, t: 170 };
  it("opens on one press, only zooming on a nearby second mouse click on the same case", () => {
    expect(columnGesture(down, up, null, true)).toBe("select");
    expect(columnGesture(down, up, down, false)).toBe("select");
    expect(columnGesture(down, up, down, true)).toBe("zoom");
    expect(columnGesture(down, up, { ...down, x: 80 }, true)).toBe("select");
    expect(columnGesture(down, up, { ...down, t: -200 }, true)).toBe("select");
  });
  it("ignores cancelled gestures, holds and drags even if only the release moved", () => {
    expect(columnGesture(null, up, null, true)).toBe("ignore");
    expect(columnGesture(down, { ...up, t: 700 }, null, false)).toBe("ignore");
    expect(columnGesture(down, { ...up, x: 112 }, down, true)).toBe("ignore");
  });
});
