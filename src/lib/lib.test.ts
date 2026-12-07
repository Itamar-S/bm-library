import { describe, expect, it } from "vitest";
import { compressNumbers, normalizeText, padCode } from "./text";
import { linkCatalog, shelfIndex } from "./catalog";
import { searchGroups } from "./search";
import { findLocations, latestByShelf, shelfCount, toRanges, type Submission } from "./shelves";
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
  it("compresses volume lists", () => expect(compressNumbers([8, 1, 2, 3, 5, 7])).toBe("1–3, 5, 7–8"));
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
