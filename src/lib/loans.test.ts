import { expect, test } from "vitest";
import { endOfHebrewDay, hebrewMonth } from "./hebrew-date";
import { filterLoans, isLate, loanMonths, parseVols, type LoanFilter, type LoanRow } from "./loans";

test("volume numbers", () => {
  expect(parseVols("5", 10)).toEqual([5]);
  expect(parseVols(" 7 - 9, 5 5", 10)).toEqual([5, 7, 8, 9]);
  expect(parseVols("9-7", 10)).toEqual([7, 8, 9]);
  for (const bad of ["", " ", "0", "11", "א", "5-", "3.5", "8-12"]) expect(parseVols(bad, 10)).toBeNull();
});

test("a loan is late only after sunset of its last day", () => {
  const due = "2026-12-16T09:00:00+02:00"; // sunset at about 16:38
  expect(isLate(due, new Date("2026-12-16T16:00:00+02:00"))).toBe(false);
  expect(isLate(due, new Date("2026-12-16T17:00:00+02:00"))).toBe(true);
  // Due in the evening: the last day is the next one
  expect(isLate("2026-12-16T20:00:00+02:00", new Date("2026-12-17T16:00:00+02:00"))).toBe(false);
  expect(isLate(null)).toBe(false);
  expect(endOfHebrewDay(new Date("2026-12-31T20:00:00+02:00")).toISOString().slice(0, 10)).toBe("2027-01-01");
  expect(hebrewMonth(new Date("2026-12-16T09:00:00+02:00"))).toBe("טבת תשפ״ז");
});

test("the librarian's filters", () => {
  const row = (id: number, more: Partial<LoanRow>): LoanRow => ({
    id,
    person_id: 1,
    family: "לוי",
    first_name: "דן",
    group: "נ",
    phone: null,
    book_id: 1,
    code: "120.05",
    title: "משנה תורה",
    vols: 1,
    vol: null,
    borrowed_at: "2026-12-16T09:00:00+02:00",
    due_at: null,
    returned_at: null,
    ...more,
  });
  const rows = [
    row(1, {}),
    row(2, { family: "כהן", group: "צוות", code: "300.01", due_at: "2026-12-01T09:00:00Z" }),
    row(3, { group: null, code: null, borrowed_at: "2026-11-20T09:00:00Z", returned_at: "2026-12-01T09:00:00Z" }),
    row(4, { borrowed_at: "2026-10-01T09:00:00Z" }),
  ];
  const now = new Date("2026-12-16T09:00:00Z");
  const ids = (f: Partial<LoanFilter>) =>
    filterLoans(rows, { status: "all", text: "", group: null, section: 0, from: null, to: null, ...f }, now).map(
      (r) => r.id,
    );
  expect(loanMonths(rows)).toEqual(["טבת תשפ״ז", "כסלו תשפ״ז", "תשרי תשפ״ז"]);
  expect([ids({}), ids({ status: "open" }), ids({ status: "late" }), ids({ status: "returned" })]).toEqual([
    [1, 2, 3, 4],
    [1, 2, 4],
    [2],
    [3],
  ]);
  expect([ids({ group: "נ" }), ids({ group: "" }), ids({ section: 3 })]).toEqual([[1, 4], [3], [2]]);
  expect([ids({ from: 1 }), ids({ to: 1 }), ids({ from: 1, to: 1 })]).toEqual([[1, 2, 3], [3, 4], [3]]);
  expect([ids({ text: "תורה לוי" }), ids({ text: "300" }), ids({ text: "120.0" })]).toEqual([[1, 3, 4], [2], [1, 4]]);
});
