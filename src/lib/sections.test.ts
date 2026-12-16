import { describe, expect, test } from "vitest";
import {
  browseSections,
  countBooks,
  DEFAULT_SECTIONS,
  mergeNext,
  partRanges,
  placeOf,
  putSub,
  removeSub,
  splitSub,
  treeProblem,
  type SectionTree,
} from "./sections";

const sub = (from: number, name: string, to = from, parts: [string, string][] = []) => ({
  from,
  to,
  name,
  parts: parts.map(([start, p]) => ({ start, name: p })),
});
const tree: SectionTree = [
  { n: 1, name: "מקרא", subs: [sub(145, "ליקוטים"), sub(146, "ליקוטים"), sub(147, "עיונים"), sub(165, "פירושים")] },
  {
    n: 5,
    name: "הלכה",
    subs: [
      sub(560, "מילה", 560, [
        ["560.00", "מילה"],
        ["560.30", "גירות"],
        ["560.50", "אבילות"],
      ]),
    ],
  },
];
const subs = (t: SectionTree, n = 1) => t.find((s) => s.n === n)!.subs;

describe("the library's own list", () => {
  test("is complete and valid", () => {
    expect(treeProblem(DEFAULT_SECTIONS)).toBeNull();
    expect(DEFAULT_SECTIONS.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const all = DEFAULT_SECTIONS.flatMap((s) => s.subs);
    // 229 rows in the file: 216 whole numbers, and 13 that start in the middle of one
    expect(all.length).toBe(216);
    expect(all.flatMap((s) => s.parts.filter((p) => !p.start.endsWith(".00"))).length).toBe(13);
  });

  test("places books", () => {
    expect(placeOf(DEFAULT_SECTIONS, "560.35")).toEqual([
      "אחרונים - חיבורים הלכתיים",
      "ספרי הלכה - מילה",
      "ספרי הלכה - גירות",
    ]);
    expect(placeOf(DEFAULT_SECTIONS, "166.01")).toEqual(["מקרא"]);
  });
});

test("ranges of parts", () => {
  expect(partRanges(subs(tree, 5)[0]!).map((p) => `${p.start}-${p.end} ${p.name}`)).toEqual([
    "560.00-560.29 מילה",
    "560.30-560.49 גירות",
    "560.50-560.99 אבילות",
  ]);
  const late = sub(145, "כללי", 147, [["147.00", "סוף"]]);
  expect(partRanges(late).map((p) => `${p.start}-${p.end} ${p.name}`)).toEqual([
    "145.00-146.99 כללי",
    "147.00-147.99 סוף",
  ]);
});

describe("browsing", () => {
  const codes = ["145.01", "145.02", "165.01", "166.01", "166.02", "560.01", "560.30", "560.49", "560.50"];

  test("counts, nesting and unassigned numbers", () => {
    const [one, five] = browseSections(tree, codes);
    expect([one!.count, one!.children!.map((c) => [c.label, c.count, c.range])]).toEqual([
      5,
      [
        ["ליקוטים", 2, "145"],
        ["פירושים", 1, "165"],
        ["לא משויכים לתת-מדור", 2, undefined],
      ],
    ]);
    expect(one!.children!.at(-1)!.children).toEqual([{ key: "166", label: "מספר 166", count: 2, range: "166" }]);
    expect(five!.children![0]!.children!.map((c) => [c.label, c.count, c.range])).toEqual([
      ["מילה", 1, "560.00-560.29"],
      ["גירות", 2, "560.30-560.49"],
      ["אבילות", 1, "560.50-560.99"],
    ]);
  });
});

describe("editing", () => {
  test("merging the same name gives one sub-section", () => {
    expect(subs(mergeNext(tree, 1, 145))[0]).toEqual(sub(145, "ליקוטים", 146));
  });

  test("merging different names keeps them as parts, and splitting brings them back", () => {
    const merged = mergeNext(mergeNext(tree, 1, 145), 1, 145);
    expect(subs(merged)[0]).toEqual(
      sub(145, "ליקוטים", 147, [
        ["145.00", "ליקוטים"],
        ["147.00", "עיונים"],
      ]),
    );
    expect(splitSub(merged, 1, 145)).toEqual(tree);
  });

  test("merging over a gap takes the unassigned numbers in", () => {
    const merged = mergeNext(tree, 1, 147);
    expect(subs(merged).at(-1)).toMatchObject({ from: 147, to: 165 });
    expect(countBooks(merged, ["150.01"])[0]!.loose).toEqual([]);
  });

  test("a part inside one of the numbers survives merge and split", () => {
    const t = putSub(tree, 5, null, sub(561, "שונות"));
    expect(splitSub(mergeNext(t, 5, 560), 5, 560)).toEqual(t);
  });

  test("changing, adding and removing", () => {
    expect(subs(putSub(tree, 1, 165, sub(165, "פירושים", 166))).at(-1)!.to).toBe(166);
    expect(subs(putSub(tree, 1, null, sub(150, "חדש"))).map((s) => s.from)).toEqual([145, 146, 147, 150, 165]);
    expect(subs(removeSub(tree, 1, 146)).map((s) => s.from)).toEqual([145, 147, 165]);
  });

  test("what cannot be saved", () => {
    const bad = (s: ReturnType<typeof sub>) => treeProblem(putSub(tree, 1, null, s));
    expect(bad(sub(150, "חדש"))).toBeNull();
    expect(bad(sub(144, "חופף", 145))).toContain("145");
    expect(bad(sub(250, "מדור אחר"))).toContain("100 עד 199");
    expect(bad(sub(150, " "))).toContain("חסר שם");
    expect(bad(sub(150, "א", 150, [["151.00", "ב"]]))).toContain("מחוץ");
    expect(bad(sub(150, "א", 150, [["150.3", "ב"]]))).toContain("לא מספר קטלוגי");
    expect(
      bad(
        sub(150, "א", 150, [
          ["150.30", "ב"],
          ["150.30", "ג"],
        ]),
      ),
    ).toContain("שני טווחים");
  });
});
