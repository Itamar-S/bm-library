// What the catalog and the librarian's page share about loans.

import { endOfHebrewDay, hebrewMonth } from "./hebrew-date";
import { normalizeText } from "./text";

/** "5", "5, 7-9": volume numbers, in order. Null when it is not a list of volumes this book has. */
export function parseVols(text: string, last: number): number[] | null {
  const out = new Set<number>();
  const parts = text
    .replace(/\s*[-–]\s*/g, "-")
    .split(/[,;\s]+/)
    .filter(Boolean);
  for (const part of parts) {
    const m = /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(part);
    if (!m) return null;
    const ends = [Number(m[1]), Number(m[2] ?? m[1])].toSorted((a, b) => a - b) as [number, number];
    if (ends[0] < 1 || ends[1] > last) return null;
    for (let v = ends[0]; v <= ends[1]; v++) out.add(v);
  }
  return out.size ? [...out].toSorted((a, b) => a - b) : null;
}

/** Late from the sunset that ends the last day. */
export const isLate = (due: string | null, now = new Date()) => !!due && endOfHebrewDay(new Date(due)) <= now;

/** Whole days since it became late. The first day counts as 1; 0 when it is not late. */
export const daysLate = (due: string | null, now = new Date()) =>
  due && isLate(due, now) ? Math.floor((now.getTime() - endOfHebrewDay(new Date(due)).getTime()) / 86_400_000) + 1 : 0;

// ---- The librarian's list

export interface LoanRow {
  id: number;
  person_id: number;
  family: string;
  first_name: string;
  group: string | null;
  phone: string | null;
  book_id: number;
  code: string | null;
  title: string | null;
  vols: number | null;
  vol: number | null;
  borrowed_at: string;
  due_at: string | null;
  returned_at: string | null;
  /** the borrower, or their group, is without limits */
  unlimited?: boolean;
}

export type LoanStatus = "open" | "late" | "returned" | "all";

export interface LoanFilter {
  status: LoanStatus;
  /** words from the person or the book, or the start of a number */
  text: string;
  /** null: any */
  group: string | null;
  /** first digit of the number; 0: any */
  section: number;
  /** Hebrew months as in loanMonths(), by index; from is the older one */
  from: number | null;
  to: number | null;
}

/** Hebrew months that have loans, newest first. `rows` are newest first. */
export function loanMonths(rows: LoanRow[]): string[] {
  return [...new Set(rows.map((r) => monthOf(r)))];
}
const months = new Map<string, string>();
function monthOf(r: LoanRow): string {
  let month = months.get(r.borrowed_at);
  if (!month) months.set(r.borrowed_at, (month = hebrewMonth(new Date(r.borrowed_at))));
  return month;
}

export function filterLoans(rows: LoanRow[], f: LoanFilter, now = new Date()): LoanRow[] {
  const words = normalizeText(f.text).split(" ").filter(Boolean);
  const code = /^\d{3}(\.\d*)?$/.test(f.text.trim()) ? f.text.trim() : null;
  const order = new Map(loanMonths(rows).map((m, i) => [m, i]));
  return rows.filter((r) => {
    if (f.status === "open" && r.returned_at) return false;
    if (f.status === "late" && (r.returned_at || !isLate(r.due_at, now))) return false;
    if (f.status === "returned" && !r.returned_at) return false;
    if (f.group !== null && (r.group ?? "") !== f.group) return false;
    if (f.section && Number(r.code?.[0]) !== f.section) return false;
    const month = order.get(monthOf(r))!;
    if ((f.from !== null && month > f.from) || (f.to !== null && month < f.to)) return false;
    if (code) return !!r.code?.startsWith(code);
    if (!words.length) return true;
    const text = normalizeText(`${r.family} ${r.first_name} ${r.title}`);
    return words.every((w) => text.includes(w));
  });
}

// ---- Whom to remind

export interface Borrower {
  id: number;
  family: string;
  first_name: string;
  group: string | null;
  phone: string | null;
  loans: LoanRow[];
}

function byPerson(rows: LoanRow[]): Borrower[] {
  const people = new Map<number, Borrower>();
  for (const r of rows) {
    const known = people.get(r.person_id);
    if (known) known.loans.push(r);
    else
      people.set(r.person_id, {
        id: r.person_id,
        family: r.family,
        first_name: r.first_name,
        group: r.group,
        phone: r.phone,
        loans: [r],
      });
  }
  return [...people.values()];
}

/** People with late books, only those books, the longest wait first. */
export function lateBorrowers(rows: LoanRow[], now = new Date()): Borrower[] {
  const worst = (b: Borrower) => Math.max(...b.loans.map((l) => daysLate(l.due_at, now)));
  const late = byPerson(rows.filter((r) => !r.returned_at && isLate(r.due_at, now)));
  for (const b of late) b.loans.sort((x, y) => x.due_at!.localeCompare(y.due_at!));
  return late.sort((a, b) => worst(b) - worst(a) || b.loans.length - a.loans.length);
}

/** People who have more books than the rules allow, with all of them. Not those who have no limits. */
export const heavyBorrowers = (rows: LoanRow[], max: number | null): Borrower[] =>
  max === null
    ? []
    : byPerson(rows.filter((r) => !r.returned_at && !r.unlimited))
        .filter((b) => b.loans.length > max)
        .sort((a, b) => b.loans.length - a.loans.length);
