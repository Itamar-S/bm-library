import { expect, test } from "vitest";
import { endOfHebrewDay, hebrewMonth } from "./hebrew-date";
import {
  daysLate,
  filterLoans,
  heavyBorrowers,
  isLate,
  lateBorrowers,
  loanMonths,
  parseVols,
  type LoanFilter,
  type LoanRow,
} from "./loans";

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

test("whom to remind", () => {
  const now = new Date("2026-12-16T12:00:00+02:00");
  const loan = (id: number, person: number, due: string | null, returned: string | null = null) =>
    ({ id, person_id: person, family: `א${person}`, first_name: "", due_at: due, returned_at: returned }) as LoanRow;
  const day = (d: number) => `2026-12-${String(d).padStart(2, "0")}T10:00:00+02:00`;
  // Due on the 15th: late since its sunset, so this is the first day
  expect([daysLate(day(15), now), daysLate(day(14), now), daysLate(day(16), now), daysLate(null, now)]).toEqual([
    1, 2, 0, 0,
  ]);
  const rows = [
    loan(1, 1, day(14)),
    loan(2, 1, day(20)),
    loan(3, 1, null),
    loan(4, 2, day(10)),
    loan(5, 2, day(1), day(2)),
    loan(6, 3, day(30)),
  ];
  expect(lateBorrowers(rows, now).map((b) => [b.id, b.loans.map((l) => l.id)])).toEqual([
    [2, [4]],
    [1, [1]],
  ]);
  expect(heavyBorrowers(rows, 2).map((b) => [b.id, b.loans.length])).toEqual([[1, 3]]);
  expect([heavyBorrowers(rows, 3), heavyBorrowers(rows, null)]).toEqual([[], []]);
});

test("whoever has no limits is never over the amount", () => {
  const loan = (id: number, person_id: number, unlimited: boolean) =>
    ({
      id,
      person_id,
      unlimited,
      family: "",
      first_name: "",
      returned_at: null,
      due_at: null,
      borrowed_at: "",
    }) as LoanRow;
  const rows = [loan(1, 1, true), loan(2, 1, true), loan(3, 2, false), loan(4, 2, false)];
  expect(heavyBorrowers(rows, 1).map((b) => b.id)).toEqual([2]);
});
