// Working out new numbers for a range of books. Nothing here changes anything: the librarian sees
// the plan first, and the database receives exactly what was shown.

import { normalizeCode, type LibraryBook } from "./books";
import { findLocations, type ShelfRange } from "./shelves";

/**
 * The first book always gets the number that was typed. After it,
 * keep: the same distances, so gaps stay gaps
 * close: one after the other, without gaps
 * free: one after the other, stepping over numbers that other books have
 */
export type Method = "keep" | "close" | "free";

export interface MoveRow {
  book: LibraryBook;
  code: string;
  /** works bound in it, which move along */
  bound: number;
  /** other books that already have the new number */
  taken: LibraryBook[];
}

// A number in thousandths: "104.115" -> 104115
const units = (code: string) => Number(code.slice(0, 3)) * 1000 + Number(code.slice(4).padEnd(3, "0"));
const toCode = (u: number) => {
  const rest = String(u % 1000).padStart(3, "0");
  return `${Math.floor(u / 1000)}.${rest.endsWith("0") ? rest.slice(0, 2) : rest}`;
};
const LAST = units("999.99");

/** The ends of a range as typed: "380" as its end means everything up to 380.99. */
export function readRange(from: string, to: string): { from: string; to: string } | null {
  const a = normalizeCode(from);
  const b = /^\s*\d{3}\s*$/.test(to) && normalizeCode(to) ? `${to.trim()}.999` : normalizeCode(to);
  return a && b && a <= b ? { from: a, to: b } : null;
}

export function planMove(
  books: LibraryBook[],
  range: { from: string; to: string },
  target: string,
  method: Method,
): MoveRow[] | { problem: string } {
  const standing = books.filter((b) => b.code && !b.parent_id);
  const moving = standing
    .filter((b) => b.code! >= range.from && b.code! <= range.to)
    .toSorted((a, b) => (a.code! < b.code! ? -1 : a.code! > b.code! ? 1 : a.id - b.id));
  if (!moving.length) return { problem: "אין ספרים בטווח הזה." };
  const ids = new Set(moving.map((b) => b.id));
  const others = new Map<string, LibraryBook[]>();
  for (const b of standing) if (!ids.has(b.id)) others.set(b.code!, [...(others.get(b.code!) ?? []), b]);

  // Books that share a number go on sharing the new one
  const codes = new Map<string, string>();
  let next = units(target);
  for (const old of new Set(moving.map((b) => b.code!))) {
    let at = next;
    if (method === "keep") at = units(target) + units(old) - units(moving[0]!.code!);
    else {
      // .00 only when it was typed as the first number
      while ((at % 1000 === 0 && at !== units(target)) || (method === "free" && others.has(toCode(at)))) at += 10;
      next = at + 10;
    }
    if (at > LAST) return { problem: "המספרים החדשים עוברים את 999.99. בחרו מספר התחלה נמוך יותר." };
    codes.set(old, toCode(at));
  }
  if ([...codes].every(([old, code]) => old === code)) return { problem: "המספרים החדשים זהים לקיימים." };

  const bound = new Map<number, number>();
  for (const b of books) if (b.parent_id) bound.set(b.parent_id, (bound.get(b.parent_id) ?? 0) + 1);
  return moving.map((book) => {
    const code = codes.get(book.code!)!;
    return { book, code, bound: bound.get(book.id) ?? 0, taken: others.get(code) ?? [] };
  });
}

export interface ShelfEffect {
  /** column -> shelves where the books are shown now, and where they will be */
  before: Map<string, number[]>;
  after: Map<string, number[]>;
  /** books that will have no place on the map */
  lost: number;
}

/** What the site will show: places come from the numbers mapped on each shelf, which stay as they are. */
export function shelfEffect(rows: MoveRow[], ranges: ShelfRange[]): ShelfEffect {
  const out: ShelfEffect = { before: new Map(), after: new Map(), lost: 0 };
  const add = (map: Map<string, number[]>, code: string, vols: number) => {
    const { hits } = findLocations(ranges, code, vols);
    for (const h of hits) map.set(h.col, [...new Set([...(map.get(h.col) ?? []), h.shelf])]);
    return hits.length;
  };
  for (const { book, code } of rows) {
    if (book.rare) continue; // in the cabinet, not on the map
    const had = add(out.before, book.code!, book.vols ?? 0);
    if (!add(out.after, code, book.vols ?? 0) && had) out.lost++;
  }
  return out;
}
