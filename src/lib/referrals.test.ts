import { describe, expect, it } from "vitest";
import { linkCatalog } from "./catalog";
import { follow, hints, type Referral } from "./referrals";
import { mergeHits, searchGroups } from "./search";

const REFS: Referral[] = [
  { id: 1, kind: "name", word: "תלמוד המערב", target: "תלמוד ירושלמי" },
  { id: 2, kind: "word", word: "חמישה", target: "חמשה" },
  { id: 3, kind: "word", word: 'שו"ע', target: "שלחן ערוך" },
  { id: 4, kind: "word", word: "שולחן", target: "שלחן" },
  { id: 5, kind: "name", word: "אמונות", book: "7", title: "האמונות והדעות" },
];

describe("referrals", () => {
  it("adds the other name to a whole search only", () => {
    expect(follow("תלמוד המערב", REFS)).toEqual({
      queries: ["תלמוד ירושלמי"],
      also: [{ word: "תלמוד המערב", to: "תלמוד ירושלמי" }],
    });
    expect(follow("תלמוד המערב ברכות", REFS)).toEqual({ queries: [], also: [] });
    expect(follow("תלמוד המערב", REFS, false).also).toEqual([]);
  });
  it("follows spellings inside a search, both ways and one after another", () => {
    expect(follow("חמישה חומשי תורה", REFS).queries).toEqual(["חמשה חומשי תורה"]);
    expect(follow("חמשה חומשי תורה", REFS).queries).toEqual(["חמישה חומשי תורה"]);
    expect(follow('קיצור שו"ע', REFS).queries).toEqual(["קיצור שלחנ ערוכ", "קיצור שולחנ ערוכ"]);
    expect(follow("חמישהים", REFS).queries).toEqual([]);
    expect(follow("", REFS)).toEqual({ queries: [], also: [] });
  });
  it("offers names while they are typed, and opens a book that has no other search", () => {
    expect(hints("תלמוד המ", REFS)).toEqual([{ word: "תלמוד המערב", to: "תלמוד ירושלמי" }]);
    expect(hints("תל", REFS)).toEqual([]);
    expect(hints("תלמוד המערב", REFS)).toEqual([]);
    expect(follow("אמונות", REFS).also).toEqual([{ word: "אמונות", to: "האמונות והדעות", book: "7" }]);
  });
  it("shows both spellings, what was typed first, and finds a book by its other name", () => {
    const { groups } = linkCatalog(
      [
        { id: "1", code: "100.01", title: "חמשה חומשי תורה" },
        { id: "2", code: "100.02", title: "חמישה חומשי תורה" },
        { id: "7", code: "700.01", title: "האמונות והדעות" },
      ],
      [...REFS, { id: 6, kind: "name", word: "הנבחר", book: "7", title: "האמונות והדעות" }],
    );
    const both = mergeHits(["חמישה חומשי", "חמשה חומשי"].map((q) => searchGroups(groups, q)));
    expect(both.map((h) => h.group.id)).toEqual(["2", "1"]);
    expect(searchGroups(groups, "הנבח", "title").map((h) => h.group.id)).toEqual(["7"]);
  });
});
