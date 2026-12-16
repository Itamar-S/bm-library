import { expect, test } from "vitest";
import { placesOf, suggest, writeFree } from "./numbers";
import { DEFAULT_SECTIONS, type SectionTree } from "./sections";

const tree: SectionTree = [
  {
    n: 1,
    name: "א",
    subs: [
      { from: 100, to: 100, name: "ליקוטים", parts: [] },
      { from: 101, to: 101, name: "ליקוטים", parts: [] },
      { from: 110, to: 111, name: "ממוזג", parts: [] },
      {
        from: 120,
        to: 120,
        name: "מילה",
        parts: [
          { start: "120.30", name: "גירות" },
          { start: "120.50", name: "אבילות" },
        ],
      },
      { from: 199, to: 199, name: "אחרון", parts: [] },
    ],
  },
];
const places = placesOf(tree, 1);
const at = (range: string) => places.find((p) => p.range === range)!;
/** Every number between the two is taken. */
const full =
  (...ranges: [string, string][]) =>
  (code: string) =>
    ranges.some(([a, b]) => a <= code && code <= b);

test("places", () => {
  expect(places.map((p) => `${p.range} ${p.name}`)).toEqual([
    "100 ליקוטים",
    "101 ליקוטים",
    "110-111 ממוזג",
    "120.00-120.29 מילה",
    "120.30-120.49 גירות",
    "120.50-120.99 אבילות",
    "199 אחרון",
  ]);
  expect(placesOf(DEFAULT_SECTIONS, 5).map((p) => p.range)).toContain("560.30-560.49");
});

test("the first free number, with gaps, inside the place only", () => {
  expect(suggest(tree, at("100"), (c) => c === "100.01" || c === "100.03").free[0]).toBe("100.02");
  expect(suggest(tree, at("120.30-120.49"), () => false).free).toHaveLength(20);
  expect(suggest(tree, at("120.30-120.49"), (c) => c === "120.30").free[0]).toBe("120.31");
  expect(suggest(tree, at("110-111"), full(["110.00", "110.99"])).free[0]).toBe("111.01");
});

test("a full place goes on where the same name does", () => {
  const { free, next } = suggest(tree, at("100"), full(["100.00", "101.04"]));
  expect([free, next?.code, next?.place?.range]).toEqual([[], "101.05", "101"]);
});

test("or at the next number that belongs to nobody", () => {
  expect(suggest(tree, at("110-111"), full(["110.00", "112.07"])).next).toEqual({ code: "112.08" });
  expect(suggest(tree, at("100"), full(["100.00", "101.99"])).next).toBeUndefined();
  expect(suggest(tree, at("120.30-120.49"), full(["120.30", "120.49"])).next?.code).toBe(undefined);
  expect(suggest(tree, at("199"), full(["199.00", "199.99"])).next).toBeUndefined();
});

test("written short", () => {
  expect(writeFree(["120.63", "120.65", "120.66", "121.01"])).toBe("120: 63, 65-66 · 121: 1");
});
