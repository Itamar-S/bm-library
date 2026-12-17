import { describe, expect, it } from "vitest";
import { compressNumbers, normalizeText, padCode } from "./text";
import { linkCatalog, shelfIndex } from "./catalog";
import { inRange, neighbors, numberQuery, searchGroups } from "./search";
import { findLocations, latestByShelf, shelfCount, toRanges, validShelfRange, type Submission } from "./shelves";
import type { RawBook } from "./types";

describe("text", () => {
  it("normalizes Hebrew for search", () => {
    expect(normalizeText('רש"י')).toBe("רשי");
    expect(normalizeText("בְּרֵאשִׁית  - פירוש")).toBe("בראשית פירוש");
    expect(normalizeText("דוויד")).toBe("דויד");
  });
  it("pads Dewey codes", () => {
    expect(padCode("104.2")).toBe("104.20");
    expect(padCode("100")).toBe("100.00");
    expect(padCode("104.115")).toBe("104.115");
  });
  it("compresses volume lists", () => expect(compressNumbers([8, 1, 2, 3, 5, 7])).toBe("1-3, 5, 7-8"));
});

const raw: RawBook[] = [
  { id: "1", code: "100.01", title: "תורה נביאים כתובים", vols: 3 },
  { id: "2", code: "230.02", title: "האמונות והדעות", author: "ר' סעדיה גאון" },
  { id: "3", code: "230.02", title: "ספר הגאולה", parent: "2" },
  { id: "4", code: "230.02", title: "אמונות - ראה: האמונות והדעות", parent: "2", alias: true },
];

describe("catalog + search", () => {
  const { groups } = linkCatalog(raw);
  it("groups bound works under their host", () => {
    expect(groups.map((g) => g.id)).toEqual(["1", "2"]);
    expect(groups[1]!.subs.map((s) => s.id)).toEqual(["3"]);
    expect(groups[1]!.aliases.map((s) => s.id)).toEqual(["4"]);
  });
  it("ranks and finds bound works", () => {
    expect(searchGroups(groups, "האמונות")[0]!.group.id).toBe("2");
    const hit = searchGroups(groups, "הגאולה")[0]!;
    expect(hit.group.id).toBe("2");
    expect([...hit.matched].map((m) => m.id)).toEqual(["3"]);
    expect(searchGroups(groups, "230").map((h) => h.group.id)).toEqual(["2"]);
    expect(searchGroups(groups, "נביאים", "title").map((h) => h.group.id)).toEqual(["1"]);
    expect(searchGroups(groups, "גאולה", "title").map((h) => h.group.id)).toEqual(["2"]); // attached ה
  });
  it("lists every shelved volume", () => {
    expect(shelfIndex(raw).slice(0, 4)).toEqual([
      { code: "100.01", vol: 1 },
      { code: "100.01", vol: 2 },
      { code: "100.01", vol: 3 },
      { code: "230.02", vol: null },
    ]);
  });
});

describe("shelves", () => {
  const row = (
    column_id: string,
    shelf_num: number,
    start: string,
    end: string,
    extra: Partial<Submission> = {},
  ): Submission => ({
    column_id,
    shelf_num,
    status: "indexed",
    start_code: start,
    start_vol: null,
    end_code: end,
    end_vol: null,
    created_at: "",
    ...extra,
  });
  const ranges = toRanges(
    latestByShelf([
      row("A1", 1, "100.00", "100.01", { end_vol: 2 }),
      row("A1", 2, "100.01", "105", { start_vol: 3 }),
      row("A1", 3, "900", "901"),
      row("A1", 3, "106", "110"), // newer row for the same shelf wins
    ]),
  );
  it("returns both inclusive sides of a shared call number in shelf order", () => {
    const shared = [row("D3", 3, "208.03", "208.44"), row("D3", 2, "206.81", "208.03")];
    for (const entries of [shared, shared.toReversed()]) {
      expect(findLocations(toRanges(latestByShelf(entries)), "208.03", 0).hits).toEqual([
        { col: "d3", shelf: 2, vols: [] },
        { col: "d3", shelf: 3, vols: [] },
      ]);
    }
  });
  it("splits a multi-volume set across shelves", () => {
    expect(findLocations(ranges, "100.01", 3).hits).toEqual([
      { col: "a1", shelf: 1, vols: [1, 2] },
      { col: "a1", shelf: 2, vols: [3] },
    ]);
  });
  it("uses the newest submission", () => {
    expect(findLocations(ranges, "107.5", 0).hits).toEqual([{ col: "a1", shelf: 3, vols: [] }]);
    expect(findLocations(ranges, "900.5", 0).hits).toEqual([]);
  });
  it("reads shelf counts from config", () => {
    const cfg = { default: 5, letters: { d: 3 }, columns: { d3: 4 } };
    expect([shelfCount("a1", cfg), shelfCount("d1", cfg), shelfCount("D3", cfg), shelfCount("d3_2", cfg)]).toEqual([
      5, 3, 4, 4,
    ]);
  });
});

describe("pasted and numeric queries", () => {
  const { groups } = linkCatalog([
    { id: "a", title: "שלום בית", author: "רמב״ם", code: "100.01" },
    { id: "b", title: "שלום", code: "199.99" },
    { id: "c", title: "בית", code: "200.00" },
  ]);
  it("preserves word boundaries and strips formatting controls", () => {
    expect(searchGroups(groups, "שָׁלוֹם־בַּיִת")[0]?.group.id).toBe("a");
    expect(searchGroups(groups, "של\u200bומ")[0]?.group.id).toBe("b");
    expect(searchGroups(groups, "רמב”ם", "author")[0]?.group.id).toBe("a");
    expect(searchGroups(groups, "\u2066100.01\u2069", "code")[0]?.group.id).toBe("a");
  });
  it("matches inclusive classification ranges, including the last subdivision", () => {
    expect(searchGroups(groups, "100 - 199", "code").map((h) => h.group.id)).toEqual(["a", "b"]);
    expect(searchGroups(groups, "100.01-199.98").map((h) => h.group.id)).toEqual(["a"]);
    expect(searchGroups(groups, "199-100")).toEqual([]);
  });
  it("matches undotted codes and Hebrew typed on an English keyboard", () => {
    expect(searchGroups(groups, "10001")[0]?.group.id).toBe("a");
    expect(searchGroups(groups, "akuo")[0]?.group.id).toBe("b");
  });
});

describe("numbers as addresses", () => {
  const books = ["230.01", "230.02", "230.05", "230.50", "231.01", "500.01"];
  const { groups } = linkCatalog([
    ...books.map((code) => ({ id: code, code, title: "א" })),
    { id: "x", code: "900.01", title: "תריג 613" },
  ]);
  it("tells a full number, a part of one, a range and words", () => {
    expect(numberQuery("23002", "all")).toEqual({ code: "230.02", range: false, full: true });
    expect(numberQuery("230.5", "all")).toEqual({ code: "230.5", range: false, full: false });
    expect(numberQuery("230-231", "all")?.range).toBe(true);
    expect([numberQuery("230 רשי", "all"), numberQuery("230", "title"), numberQuery(" ", "code")]).toEqual([
      null,
      null,
      null,
    ]);
  });
  it("ranges include everything that starts with their end", () => {
    const test = (range: string, code: string) => inRange(range)(code);
    expect([
      test("100-199", "199.99"),
      test("100-199", "200.00"),
      test("120", "120.50"),
      test("120", "121.01"),
    ]).toEqual([true, false, true, false]);
    expect([
      test("560.30-560.49", "560.30"),
      test("560.30-560.49", "560.495"),
      test("560.30-560.49", "560.50"),
    ]).toEqual([true, true, false]);
  });
  it("finds what stands around a number, taken or not", () => {
    const near = (code: string, n: number) => neighbors(groups, code, n).map((g) => g.code);
    expect(near("230.02", 1)).toEqual(["230.01", "230.05"]);
    expect(near("230.77", 2)).toEqual(["230.05", "230.50", "231.01", "500.01"]);
    expect(near("100.01", 1)).toEqual(["230.01"]);
    expect(near("999.99", 1)).toEqual(["900.01"]);
  });
  it("searches a short number as a word when no catalog number starts with it", () => {
    expect(searchGroups(groups, "613").map((h) => h.group.id)).toEqual(["x"]);
    expect(searchGroups(groups, "613", "code")).toEqual([]);
  });
});

it("rejects incomplete, nonnumeric and reversed shelf boundaries", () => {
  expect(validShelfRange("310.12", "310.", 0, 0)).toBe(false);
  expect(validShelfRange("abc", "400", 0, 0)).toBe(false);
  expect(validShelfRange("370.88", "370.43", 0, 0)).toBe(false);
  expect(validShelfRange("310.2", "310.20", 3, 2)).toBe(false);
  expect(validShelfRange("310.2", "310.20", 3, 0)).toBe(true);
  expect(validShelfRange("310", "311", 3, 1)).toBe(true);
});

it("leaves rare books, and works bound in them, out of the shelf order", () => {
  const raw = [
    { id: "1", code: "100.01", rare: true },
    { id: "2", code: "100.01", parent: "1" },
    { id: "3", code: "100.02" },
  ];
  expect(shelfIndex(raw)).toEqual([{ code: "100.02", vol: null }]);
});
