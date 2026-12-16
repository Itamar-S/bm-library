import { expect, test } from "vitest";
import type { LibraryBook } from "../lib/books";
import { findBooks } from "./store";

const book = (id: number, code: string | null, title: string, more: Partial<LibraryBook> = {}) =>
  ({ id, code, title, parent_id: null, ...more }) as LibraryBook;
const list = [
  book(1, "120.50", "משנה תורה", { honorific: "ר'", first_name: "משה", family: "בן מימון", nickname: 'רמב"ם' }),
  book(2, "120.05", "כרוך", { parent_id: 3 }),
  book(3, "120.05", "תורה שלמה"),
  book(4, null, "בלי מספר"),
];
const ids = (q: string) => findBooks(list, q).map((b) => b.id);

test("by number: the volume before what is bound in it", () => {
  expect(ids("120")).toEqual([3, 2, 1]);
  expect(ids("120.0")).toEqual([3, 2]);
  expect(ids("120.5")).toEqual([1]);
});

test("by words from the title and the author; titles that start with them first", () => {
  expect(ids("רמבם משנה")).toEqual([1]);
  expect(ids("תורה")).toEqual([3, 1]);
  expect(ids("בלי")).toEqual([4]);
  expect(ids("  ")).toEqual([]);
  expect(ids("אין כזה")).toEqual([]);
});
