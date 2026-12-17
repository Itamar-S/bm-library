import { Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { doors, entrance, inside, layout, outline, wallRuns } from "./model/room";
import {
  BASE_FOV,
  PLAN_FOV,
  canStand,
  columnDistance,
  crosses,
  dive,
  dragged,
  ease,
  exploreFov,
  fitDistance,
  gap,
  type Ground,
  halfTan,
  holdOver,
  hull,
  labelSpot,
  lensZoom,
  nearTurn,
  nextView,
  type NavMode,
  planFrame,
  room,
  shutOff,
  sight,
  slide,
  standBefore,
  standNear,
  startView,
  twoFingers,
  wallGap,
  wheelFactor,
  wheelInput,
  wheelMemory,
  type WheelSample,
} from "./nav-math";
import { roomSolids } from "./navigation";

const wheel = (dy: number, rest: Partial<WheelSample> = {}): WheelSample => ({
  dx: 0,
  dy,
  mode: 0,
  ctrl: false,
  legacy: 0,
  t: 0,
  ...rest,
});
/** The kinds a run of events is taken for, `every` ms apart. */
const kinds = (events: WheelSample[], every: number, memory = wheelMemory()) =>
  events.map((e, i) => wheelInput({ ...e, t: 1000 + i * every }, memory));

describe("wheelInput", () => {
  it("knows a notch by its legacy delta, however small its pixels are", () => {
    // Chrome on a 150% screen, a Mac mouse, and a mouse set to one line per notch
    for (const dy of [66.67, 4.000244140625, 33.33, -100])
      expect(wheelInput(wheel(dy, { legacy: -120 * Math.sign(dy) }), wheelMemory())).toBe("wheel");
  });
  it("takes a trackpad swipe for a pan from its first event to its fastest", () => {
    const swipe = [1, 4, 18, 40, 96, 130, 120, 80, 31, 9, 2, 1].map((dy) => wheel(dy, { legacy: -3 * dy }));
    expect(new Set(kinds(swipe, 16))).toEqual(new Set(["pan"]));
    // The same where the browser has no legacy delta
    expect(
      new Set(
        kinds(
          swipe.map((e) => ({ ...e, legacy: 0 })),
          16,
        ),
      ),
    ).toEqual(new Set(["pan"]));
  });
  it("pans with anything sideways", () => {
    expect(wheelInput(wheel(112, { dx: 4 }), wheelMemory())).toBe("pan");
    expect(wheelInput(wheel(0, { dx: -100 }), wheelMemory())).toBe("pan");
  });
  it("takes lines and pages for a wheel", () => {
    expect(wheelInput(wheel(3, { mode: 1 }), wheelMemory())).toBe("wheel");
    expect(wheelInput(wheel(-1, { mode: 2 }), wheelMemory())).toBe("wheel");
  });
  it("finds out a fine-grained wheel by its even steps, and remembers it", () => {
    const steps = [12, 12, 12].map((dy) => wheel(dy, { legacy: -14 }));
    const memory = wheelMemory();
    expect(kinds(steps, 60, memory)).toEqual(["pan", "wheel", "wheel"]);
    expect(wheelInput(wheel(24, { legacy: -29, t: 9000 }), memory)).toBe("wheel");
    expect(wheelInput(wheel(5, { legacy: -15, t: 12000 }), memory)).toBe("pan"); // a trackpad again
  });
  it("pinches with ctrl, unless it is a mouse wheel", () => {
    expect(wheelInput(wheel(-2, { dx: 1, ctrl: true, legacy: 6 }), wheelMemory())).toBe("pinch");
    expect(wheelInput(wheel(100, { ctrl: true, legacy: -120 }), wheelMemory())).toBe("wheel");
  });
});

describe("wheelFactor", () => {
  const notch = wheelFactor(wheel(100, { legacy: -120 }));
  it("gives a notch the same travel in every browser and at every screen scale", () => {
    expect(wheelFactor(wheel(66.67, { legacy: -120 }))).toBeCloseTo(notch);
    expect(wheelFactor(wheel(4, { legacy: -120 }))).toBeCloseTo(notch);
    expect(wheelFactor(wheel(3, { mode: 1 }))).toBeCloseTo(notch);
    expect(wheelFactor(wheel(100, { ctrl: true, legacy: -120 }))).toBeCloseTo(notch);
  });
  it("zooms in for negative deltas and out for positive, symmetrically", () => {
    expect(wheelFactor(wheel(-100))).toBeLessThan(1);
    expect(wheelFactor(wheel(-100)) * wheelFactor(wheel(100))).toBeCloseTo(1);
    expect(wheelFactor(wheel(0, { ctrl: true }))).toBe(1);
  });
  it("follows a trackpad pinch one to one", () => {
    expect(wheelFactor(wheel(-100 * Math.log(1.1), { ctrl: true }))).toBeCloseTo(1 / 1.1);
  });
  it("caps one event, whatever the device reports", () => {
    expect(wheelFactor(wheel(1e6))).toBeCloseTo(notch ** 2);
    expect(wheelFactor(wheel(50, { mode: 2 }))).toBeCloseTo(notch ** 2);
  });
});

describe("twoFingers", () => {
  const at = (ax: number, ay: number, bx: number, by: number) =>
    [
      { x: ax, y: ay },
      { x: bx, y: by },
    ] as const;
  const start = at(100, 300, 200, 300);
  it("waits until it shows, and for both fingers to report", () => {
    expect(twoFingers(start, at(102, 303, 201, 302))).toBeNull();
    expect(twoFingers(start, at(100, 312, 200, 300))).toBeNull();
  });
  it("tells a pinch and a twist from fingers moving side by side", () => {
    expect(twoFingers(start, at(90, 300, 210, 300))).toBe("pinch");
    expect(twoFingers(start, at(100, 288, 200, 312))).toBe("pinch");
    expect(twoFingers(start, at(100, 300, 230, 300))).toBe("pinch"); // round a finger that stays put
    expect(twoFingers(start, at(101, 280, 202, 279))).toBe("upright");
    expect(twoFingers(start, at(120, 303, 221, 302))).toBe("level");
  });
});

describe("easing", () => {
  it("never overshoots and starts and ends at rest", () => {
    const steps = Array.from({ length: 21 }, (_, i) => ease(i / 20));
    expect(steps[0]).toBe(0);
    expect(steps[20]).toBe(1);
    steps.forEach((v, i) => i && expect(v).toBeGreaterThan(steps[i - 1]!));
    expect(steps[1]).toBeLessThan(0.01);
  });
  it("turns the short way round", () => {
    expect(nearTurn(3, -3)).toBeCloseTo(2 * Math.PI - 3);
    expect(nearTurn(0, 0.5)).toBe(0.5);
    expect(Math.abs(nearTurn(20, 0) - 20)).toBeLessThanOrEqual(Math.PI);
  });
});

describe("dive", () => {
  const map = { x: 2, y: 1.1, z: -3, turn: 0.2, tilt: 0.8, dist: 30, lens: 1 };
  const foot = { x: -6, y: 1.6, z: 4, turn: 1.8, tilt: 1.5, dist: 0, lens: 0.8 };
  it("leaves from the eye of the map and lands on the spot, looking the way it should", () => {
    const start = dive(map, foot, 0);
    expect(start.x).toBeCloseTo(2 + 30 * Math.sin(0.8) * Math.sin(0.2));
    expect(start.y).toBeCloseTo(1.1 + 30 * Math.cos(0.8));
    expect(start.tilt).toBeCloseTo(0.8);
    const end = dive(map, foot, 1);
    for (const k of ["x", "y", "z", "turn", "tilt", "lens"] as const) expect(end[k]).toBeCloseTo(foot[k]);
  });
  it("looks down at the floor as long as it is up in the air", () => {
    for (let t = 0; t <= 1; t += 0.05) {
      const { y, tilt } = dive(map, foot, t);
      if (y > 4) expect(tilt).toBeLessThan((75 * Math.PI) / 180);
    }
  });
});

const box = { x: 0, z: 0, cos: 1, sin: 0, hw: 1, hd: 0.2, tall: true };
const square = [
  [-5, -5],
  [5, -5],
  [5, 5],
  [-5, 5],
] as const;

describe("gap", () => {
  it("measures to a box from outside and from inside, with the way out", () => {
    expect(gap(box, 0, 0.7)).toMatchObject({ d: expect.closeTo(0.5), nx: 0, nz: 1 });
    expect(gap(box, 1.3, 0.6).d).toBeCloseTo(0.5);
    expect(gap(box, 0, -0.1)).toMatchObject({ d: -0.1, nz: -1 });
  });
  it("follows a turned box", () => {
    const turned = { ...box, cos: Math.cos(Math.PI / 2), sin: Math.sin(Math.PI / 2) };
    expect(gap(turned, 0, 1.5).d).toBeCloseTo(0.5);
    expect(gap(turned, 0.5, 0)).toMatchObject({ d: expect.closeTo(0.3), nx: expect.closeTo(1) });
  });
  it("rounds corners off", () => {
    const table = { ...box, hw: 1, hd: 1, round: 1 };
    expect(gap(table, 1.2, 1.6).d).toBeCloseTo(1);
  });
  it("measures to a piece of a ring: its faces and its ends", () => {
    const ring = { ...box, cos: 0, sin: 1, hw: 0, hd: 0.3, arc: { r: 2, half: 0.5 } };
    expect(gap(ring, 0, 3)).toMatchObject({ d: expect.closeTo(0.7), nz: expect.closeTo(1) });
    expect(gap(ring, 0, 1)).toMatchObject({ d: expect.closeTo(0.7), nz: expect.closeTo(-1) });
    expect(gap(ring, 0, 2).d).toBeCloseTo(-0.3);
    expect(gap(ring, 0, -2).d).toBeGreaterThan(3);
  });
});

describe("wallGap", () => {
  it("points into the room from either side of the wall", () => {
    expect(wallGap(square, 4, 0)).toMatchObject({ d: 1, nx: -1 });
    expect(wallGap(square, 6, 0)).toMatchObject({ d: -1, nx: -1 });
  });
});

describe("slide", () => {
  const ground: Ground = { outline: square, solids: [box] };
  it("goes straight where nothing is in the way", () => {
    expect(slide(ground, { x: -3, z: 2 }, { x: 3, z: 2.5 })).toEqual({ x: expect.closeTo(3), z: expect.closeTo(2.5) });
  });
  it("goes along a case rather than through it or to a stop", () => {
    const at = slide(ground, { x: -0.5, z: 1 }, { x: 0.4, z: -1 });
    expect(at.x).toBeGreaterThan(0.3);
    expect(at.z).toBeGreaterThanOrEqual(0.5 - 1e-3);
    expect(at.z).toBeLessThan(0.52);
  });
  it("never leaves the room, however far it is sent", () => {
    const at = slide(ground, { x: 0, z: 3 }, { x: 400, z: 300 });
    expect(wallGap(square, at.x, at.z).d).toBeGreaterThan(0.29);
  });
});

describe("holdOver", () => {
  const home = { x: 1, z: 0 };
  const middle = { x: 0, z: 0 };
  it("leaves the middle of the view alone over the building", () => {
    expect(holdOver(square, middle, home, 0.2, { x: 4, z: -4 })).toEqual({ x: 4, z: -4 });
  });
  it("stops just past its edge when zoomed in", () => {
    const at = holdOver(square, middle, home, 0.1, { x: 50, z: 0 });
    expect(at.x).toBeCloseTo(6);
  });
  it("keeps closer to the whole view the more is in view, without a jump", () => {
    let last = Infinity;
    for (let out = 0; out <= 1; out += 0.05) {
      const { x } = holdOver(square, middle, home, out, { x: 50, z: 0 });
      expect(x).toBeLessThanOrEqual(last + 1e-9);
      if (last < Infinity) expect(last - x).toBeLessThan(0.5);
      last = x;
    }
    expect(last).toBeLessThan(3.5);
  });
});

describe("hull", () => {
  it("drops the recesses and nothing else", () => {
    const corners = hull([...square, [0, 0], [4, 1]]);
    expect(corners).toHaveLength(4);
    for (const [x, z] of outline) expect(wallGap(hull(outline), x, z).d).toBeGreaterThan(-1e-9);
  });
});

describe("the library on foot", () => {
  const columns = layout(() => 6);
  const blocks = [...wallRuns.filter((w) => !w.outer), ...doors.map((d) => ({ ...d, width: d.width + 0.08 }))].map(
    ({ x, z, width, yaw }) => ({
      c: new Vector3(x, 0, z),
      hx: (Math.abs(Math.cos(yaw)) * width) / 2 + 0.06,
      hz: (Math.abs(Math.sin(yaw)) * width) / 2 + 0.06,
    }),
  );
  const ground: Ground = { outline, solids: roomSolids(columns, blocks) };
  const door = { x: entrance.x - 1.4, z: entrance.z };

  it("starts on free floor", () => {
    expect(canStand(ground, door.x, door.z)).toBe(true);
    expect(sight(ground, door, -1, 0, 4)).toBeGreaterThan(2);
  });
  it("finds a spot before every case, in its own aisle and in sight of it", () => {
    for (const col of columns) {
      const at = standBefore(ground, col, 2.5);
      expect(canStand(ground, at.x, at.z), col.id).toBe(true);
      const [dx, dz] = [at.x - col.center.x, at.z - col.center.z];
      const out = dx * col.front.x + dz * col.front.z;
      expect(out, col.id).toBeGreaterThan(col.depth / 2 + 0.25);
      const away = Math.hypot(dx, dz);
      expect(out / away, col.id).toBeGreaterThan(0.5);
      const front = col.depth / 2 + 0.04;
      const face = { x: col.center.x + col.front.x * front, z: col.center.z + col.front.z * front };
      const way = Math.hypot(at.x - face.x, at.z - face.z);
      expect(sight(ground, face, (at.x - face.x) / way, (at.z - face.z) / way, way), col.id).toBeCloseTo(way);
    }
  });
  it("keeps a wanderer inside the walls and out of the furniture", () => {
    let at: { x: number; z: number } = door;
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let gone = 0;
    for (let i = 0; i < 3000; i++) {
      const a = random() * 2 * Math.PI;
      const next = slide(ground, at, { x: at.x + 1.5 * Math.cos(a), z: at.z + 1.5 * Math.sin(a) });
      gone += Math.hypot(next.x - at.x, next.z - at.z);
      at = next;
      expect(inside(at.x, at.z)).toBe(true);
      expect(room(ground, at.x, at.z).d).toBeGreaterThan(-1e-2);
    }
    expect(gone).toBeGreaterThan(1500);
  });
  it("lands on the floor from anywhere above it", () => {
    for (const [x, z] of outline) {
      const at = standNear(ground, x * 1.2, z * 1.2);
      expect(canStand(ground, at.x, at.z)).toBe(true);
    }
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

describe("dragged", () => {
  it("tells a drag from a trembling finger", () => {
    expect(dragged({ x: 100, y: 150 }, 103, 152)).toBe(false);
    expect(dragged({ x: 100, y: 150 }, 112, 150)).toBe(true);
  });
});

describe("startView", () => {
  it("takes the link over what was chosen last, and that over the overview", () => {
    expect(startView("plan", "explore")).toBe("plan");
    expect(startView("overview", "plan")).toBe("overview");
    expect(startView(null, "explore")).toBe("explore");
    expect(startView(null, null)).toBe("overview");
  });
  it("ignores what is no view", () => {
    expect(startView("title", "plan")).toBe("plan");
    expect(startView("", "nonsense")).toBe("overview");
  });
});

describe("planFrame", () => {
  const pad = { left: 24, right: 96, top: 76, bottom: 60 };
  const points = [
    { x: 7.45, z: 9.05 },
    { x: -7, z: -12 },
    { x: 2, z: 4 },
  ];
  it("keeps the entrance, the route and the case inside the padding", () => {
    for (const [w, h] of [
      [836, 800],
      [390, 395],
      [320, 333],
    ] as const) {
      const f = planFrame(points, w, h, pad);
      for (const p of points) {
        const x = w / 2 + (p.x - f.x) / f.m;
        const y = h / 2 + (p.z - f.z) / f.m;
        expect(x).toBeGreaterThanOrEqual(pad.left - 1e-6);
        expect(x).toBeLessThanOrEqual(w - pad.right + 1e-6);
        expect(y).toBeGreaterThanOrEqual(pad.top - 1e-6);
        expect(y).toBeLessThanOrEqual(h - pad.bottom + 1e-6);
      }
    }
  });
  it("leaves context round a case by the door", () => {
    const f = planFrame([points[0]!], 836, 800, pad);
    expect(f.m * (800 - pad.top - pad.bottom)).toBeGreaterThanOrEqual(10);
  });
});

describe("labelSpot", () => {
  const size = { w: 160, h: 30 };
  const at = { x: 300, y: 300 };
  const on = (p: { x: number; y: number }) => ({ ...p, ...size });
  it("sits just above the light", () => {
    expect(labelSpot(at, size, 20, [], [], 800)).toEqual({ x: 300, y: 265 });
  });
  it("gives way to a route that comes from above, but never drops onto the light", () => {
    const route = [
      { x: 300, y: 20 },
      { x: 300, y: 300 },
    ];
    const spot = labelSpot(at, size, 20, route, [], 800);
    expect(crosses(route[0]!, route[1]!, on(spot))).toBe(false);
    expect(spot.y + size.h / 2).toBeLessThanOrEqual(at.y - 20);
  });
  it("keeps off the entrance marker and inside the canvas", () => {
    const entrance = { x: 300, y: 262, w: 70, h: 28 };
    const spot = labelSpot(at, size, 20, [], [entrance], 800);
    expect(Math.abs(spot.y - entrance.y) >= 29 || Math.abs(spot.x - entrance.x) >= 115).toBe(true);
    expect(labelSpot({ x: 10, y: 300 }, size, 20, [], [], 390).x).toBeGreaterThanOrEqual(size.w / 2);
  });
});

describe("shutOff", () => {
  it("marks a walled-in pocket, and does not leak around the edge of a row", () => {
    // 4 x 3 with a wall at i = 2: the column at i = 3 is a pocket
    const blocked = new Uint8Array(12);
    for (let j = 0; j < 3; j++) blocked[j * 4 + 2] = 1;
    expect([...shutOff(blocked, 4, [0, 0])]).toEqual([0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1]);
  });
});
