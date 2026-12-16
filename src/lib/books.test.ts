import { describe, expect, test } from "vitest";
import { COLUMNS, compareBooks, differences, findIssues, normalizeCode, parseSheet, toSheet, type Cell } from "./books";

const HEAD = COLUMNS.map(([h]) => h);
/** A sheet row from a few named columns. */
const row = (cells: Record<string, Cell>) => HEAD.map((h) => cells[h] ?? null);
const book = (id: number, code: string, title: string, vols: number, more: Record<string, Cell> = {}) =>
  row({ codeID: id, numID: code, "שם ספר": title, כרכים: vols, ...more });
const parse = (...rows: Cell[][]) => parseSheet([HEAD, ...rows]);
const parents = (...rows: Cell[][]) => parse(...rows).books.map((b) => [b.id, b.parent_id, b.alias]);

describe("reading the Excel file", () => {
  test("numbers", () => {
    expect(["104.2", 104.2, "100", "104.115", "0.00", "", null, "1234", "104.2א"].map(normalizeCode)).toEqual([
      "104.20",
      "104.20",
      "100.00",
      "104.115",
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  test("cells become fields", () => {
    const [b] = parse(
      book(7, "120.01", '  פירוש \n רש"י ', 1, { private: "שלמה", סטטוס: "נדיר", bet: "לא", עותקים: 2 }),
    ).books;
    expect(b).toMatchObject({ id: 7, title: 'פירוש רש"י', first_name: "שלמה", rare: true, bet: false, copies: 2 });
    expect(b!.notes).toBeNull();
  });

  test("columns may move or be absent, but not the required ones", () => {
    const { books } = parseSheet([
      ["כרכים", "שם ספר", "numID", "codeID"],
      [2, "ספר", "200.01", 5],
    ]);
    expect(books[0]).toMatchObject({ id: 5, code: "200.01", vols: 2, city: null });
    expect(parseSheet([["שם ספר"], ["ספר"]]).missing).toEqual(["codeID", "numID", "כרכים"]);
    expect(parseSheet([]).missing).toHaveLength(4);
  });

  test("rows without an id, repeated ids and empty rows", () => {
    const res = parse(book(1, "100.01", "א", 1), row({}), book(1, "100.02", "ב", 1), row({ "שם ספר": "ג" }));
    expect([res.books.length, res.repeatedIds, res.noId]).toEqual([1, [1], [5]]);
  });
});

describe("works bound together", () => {
  test("by the shared mark, by title, and by being the only volume", () => {
    expect(
      parents(
        book(1, "100.01", "ספר א", 1, { inbookcode: 8 }),
        book(2, "100.01", "ספר ב", 1, { inbookcode: 9 }),
        book(3, "100.01", "קונטרס", 0, { inbookcode: 9 }),
        book(4, "100.01", "הערות", 0, { "בתוך ספר": "ספר א" }),
        book(5, "100.01", "אבוד", 0),
        book(6, "100.02", "יחיד", 3),
        book(7, "100.02", "נספח", 0),
      ),
    ).toEqual([
      [1, null, false],
      [2, null, false],
      [3, 2, false],
      [4, 1, false],
      [5, null, false],
      [6, null, false],
      [7, 6, false],
    ]);
  });

  test("a chain points at the volume itself, and a circle at nothing impossible", () => {
    expect(
      parents(
        book(1, "100.01", "אאא", 1),
        book(2, "100.01", "בבב", 0, { "בתוך ספר": "אאא" }),
        book(3, "100.01", "גגג", 0, { "בתוך ספר": "בבב" }),
      ).map((p) => p[1]),
    ).toEqual([null, 1, 1]);
    const circle = parents(
      book(1, "100.01", "אאא", 0, { "בתוך ספר": "בבב" }),
      book(2, "100.01", "בבב", 0, { "בתוך ספר": "אאא" }),
    );
    expect(circle.every(([id, parent]) => id !== parent)).toBe(true);
  });

  test("another name for the same book", () => {
    expect(
      parents(book(1, "100.01", "תורה", 1), book(2, "100.01", "מאור - ראה: תורה", 0), book(3, "100.01", "ראהו", 0)),
    ).toEqual([
      [1, null, false],
      [2, 1, true],
      [3, 1, false],
    ]);
  });
});

test("exporting and importing again changes nothing", () => {
  const { books } = parse(
    book(1, "100.10", "ספר", 2, { סטטוס: "לא נדיר", bet: "כן", מדור: 1, "תת-מדור": 0 }),
    book(2, "100.10", "נספח", 0, { "הערות על הספר": "הערה" }),
    book(3, "0.00", "בלי מספר", 1),
  );
  const again = parseSheet(toSheet(books)).books;
  expect(compareBooks(books, again)).toEqual({ added: [], changed: [], absent: [] });
});

test("what an import would change", () => {
  const now = parse(book(1, "100.01", "א", 1), book(2, "100.02", "ב", 1)).books;
  const next = parse(book(2, "100.02", "ב חדש", 1), book(3, "100.03", "ג", 1)).books;
  const { added, changed, absent } = compareBooks(now, next);
  expect([added, changed, absent].map((l) => l.map((b) => b.id))).toEqual([[3], [2], [1]]);
});

test("columns missing from the file leave those fields alone", () => {
  const now = parse(book(1, "100.01", "א", 1, { "הערות על הספר": "חשוב", private: "משה" })).books;
  const file = parseSheet([
    ["codeID", "numID", "שם ספר", "כרכים"],
    [1, "100.01", "א", 1],
  ]);
  expect(compareBooks(now, file.books).changed).toHaveLength(1);
  expect(compareBooks(now, file.books, file.absent).changed).toEqual([]);
  expect(differences(now[0]!, { ...now[0]!, code: "100.02", notes: null })).toEqual([
    { label: "מספר קטלוגי", from: "100.01", to: "100.02" },
    { label: "הערות על הספר", from: "חשוב", to: "ריק" },
  ]);
});

test("the report", () => {
  const { books } = parse(
    book(1, "100.01", "א", 1, { מדור: 1, "תת-מדור": 0 }),
    book(2, "100.01", "ב", 1, { מדור: 2, "תת-מדור": 0 }),
    book(3, "", "ג", 1),
    book(4, "100.05", "ד", 0),
    book(5, "100.06", "", 1),
    row({ codeID: 6, numID: "100.07", "שם ספר": "ה" }),
  );
  expect(Object.fromEntries(findIssues(books).map((i) => [i.key, i.books.map((b) => b.id)]))).toEqual({
    "no-code": [3],
    "shared-code": [1, 2],
    "no-host": [4],
    section: [2],
    "no-title": [5],
    "no-vols": [6],
  });
});
