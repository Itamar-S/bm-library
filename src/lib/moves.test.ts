import { expect, test } from "vitest";
import type { LibraryBook } from "./books";
import { planMove, readRange, shelfEffect, type Method, type MoveRow } from "./moves";

const book = (id: number, code: string | null, more: Partial<LibraryBook> = {}) =>
  ({ id, code, title: `ספר ${id}`, parent_id: null, vols: 1, ...more }) as LibraryBook;
const list = [
  book(1, "100.01"),
  book(2, "100.03"),
  book(3, "100.03", { parent_id: 2, vols: 0 }),
  book(4, "100.03"),
  book(5, "100.10"),
  book(6, "200.02"),
  book(7, null),
];
const plan = (from: string, to: string, target: string, method: Method) => {
  const res = planMove(list, readRange(from, to)!, target, method);
  return "problem" in res
    ? res.problem
    : res.map((r) => `${r.book.id}:${r.code}${r.taken.length ? "!" : ""}`).join(" ");
};

test("ranges as typed", () => {
  expect(readRange("100.1", "100")).toEqual({ from: "100.10", to: "100.999" });
  expect(readRange("100", "100.5")).toEqual({ from: "100.00", to: "100.50" });
  expect([readRange("100.5", "100.1"), readRange("", "100"), readRange("100", "x")]).toEqual([null, null, null]);
});

test("the three ways to number", () => {
  expect(plan("100.01", "100.10", "200.01", "keep")).toBe("1:200.01 2:200.03 4:200.03 5:200.10");
  expect(plan("100.01", "100.10", "200.01", "close")).toBe("1:200.01 2:200.02! 4:200.02! 5:200.03");
  expect(plan("100.01", "100.10", "200.01", "free")).toBe("1:200.01 2:200.03 4:200.03 5:200.04");
  // The first book gets the typed number, also when the range starts before it
  expect(plan("100", "100", "300.00", "keep")).toBe("1:300.00 2:300.02 4:300.02 5:300.09");
});

test("making room inside the same numbers, and passing .99", () => {
  expect(plan("100.01", "100.10", "100.02", "keep")).toBe("1:100.02 2:100.04 4:100.04 5:100.11");
  expect(plan("100.01", "100.03", "100.10", "close")).toBe("1:100.10! 2:100.11 4:100.11");
  expect(plan("100", "100", "300.99", "close")).toBe("1:300.99 2:301.01 4:301.01 5:301.02");
  expect(plan("100", "100", "300.00", "close")).toBe("1:300.00 2:300.01 4:300.01 5:300.02");
});

test("three decimals keep their distance", () => {
  const res = planMove(
    [book(1, "104.10"), book(2, "104.115")],
    { from: "104.10", to: "104.20" },
    "105.10",
    "keep",
  ) as MoveRow[];
  expect(res.map((r) => r.code)).toEqual(["105.10", "105.115"]);
});

test("what cannot be done", () => {
  expect(plan("500", "500", "600.01", "keep")).toBe("אין ספרים בטווח הזה.");
  expect(plan("100", "100", "100.01", "keep")).toBe("המספרים החדשים זהים לקיימים.");
  expect(plan("100", "100", "999.98", "close")).toContain("999.99");
});

test("bound works are counted, and the map's answer before and after", () => {
  const rows = planMove(list, readRange("100", "100")!, "200.01", "keep") as MoveRow[];
  expect(rows.map((r) => r.bound)).toEqual([0, 1, 0, 0]);
  const shelf = (col: string, n: number, start: string, end: string) => ({
    col,
    shelf: n,
    start,
    end,
    sVol: 0,
    eVol: 0,
  });
  const effect = shelfEffect(rows, [
    shelf("a1", 1, "100.00", "100.05"),
    shelf("a1", 2, "100.06", "100.20"),
    shelf("b2", 3, "200.00", "200.03"),
  ]);
  expect([[...effect.before], [...effect.after], effect.lost]).toEqual([[["a1", [1, 2]]], [["b2", [3]]], 1]);
});
