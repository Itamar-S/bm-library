// The catalog as the librarian sees it: every Excel column, how works bound in one volume are
// linked, what looks wrong, and the way back to Excel.

import { normalizeText } from "./text";

export type Cell = string | number | boolean | Date | null | undefined;

export interface LibraryBook {
  id: number;
  /** "104.20"; null when the file has no usable number */
  code: string | null;
  title: string | null;
  honorific: string | null;
  first_name: string | null;
  family: string | null;
  nickname: string | null;
  contributors: string | null;
  publisher: string | null;
  city: string | null;
  year: string | null;
  /** 0: printed inside another book */
  vols: number | null;
  copies: number | null;
  rare: boolean | null;
  /** as written in the file; the number itself decides where a book belongs */
  section: number | null;
  subsection: number | null;
  in_book: string | null;
  in_book_code: number | null;
  bet: boolean | null;
  notes: string | null;
  parent_id: number | null;
  alias: boolean;
}

export const bookText = (b: LibraryBook) =>
  normalizeText([b.title, b.honorific, b.first_name, b.family, b.nickname, b.contributors].join(" "));

type Kind = "text" | "int" | "code" | "rare" | "yes";
type Field = Exclude<keyof LibraryBook, "parent_id" | "alias">;

/** Excel heading -> field, in the order of the exported file. */
export const COLUMNS: readonly (readonly [heading: string, field: Field, kind: Kind, width: number])[] = [
  ["codeID", "id", "int", 9],
  ["numID", "code", "code", 9],
  ["שם ספר", "title", "text", 40],
  ["title", "honorific", "text", 8],
  ["family", "family", "text", 18],
  ["private", "first_name", "text", 18],
  ["nickn", "nickname", "text", 14],
  ["מחבר נוסף", "contributors", "text", 22],
  ["המוציא לאור", "publisher", "text", 30],
  ["עיר ההוצאה לאור", "city", "text", 16],
  ["שנת ההוצאה לאור", "year", "text", 14],
  ["כרכים", "vols", "int", 8],
  ["עותקים", "copies", "int", 8],
  ["סטטוס", "rare", "rare", 10],
  ["מדור", "section", "int", 8],
  ["תת-מדור", "subsection", "int", 9],
  ["בתוך ספר", "in_book", "text", 30],
  ["הערות על הספר", "notes", "text", 50],
  ["bet", "bet", "yes", 6],
  ["inbookcode", "in_book_code", "int", 11],
];
const REQUIRED = ["codeID", "numID", "שם ספר", "כרכים"];

export const cleanText = (v: Cell): string | null => {
  const s = v == null ? "" : String(v).replace(/\s+/g, " ").trim();
  return s && s.toLowerCase() !== "nan" ? s : null;
};

const toInt = (v: Cell): number | null => {
  const m = /\d+/.exec(cleanText(v) ?? "");
  return m ? Number(m[0]) : null;
};

/** 104.2 -> "104.20": Excel drops trailing zeros when the column holds numbers. */
export function normalizeCode(v: Cell): string | null {
  const m = /^([1-9]\d{2})(?:\.(\d{1,3}))?$/.exec(cleanText(v) ?? "");
  return m ? `${m[1]}.${(m[2] ?? "").padEnd(2, "0")}` : null;
}

function readCell(kind: Kind, v: Cell): string | number | boolean | null {
  if (kind === "int") return toInt(v);
  if (kind === "code") return normalizeCode(v);
  const text = cleanText(v);
  if (kind === "text" || text == null) return text;
  return kind === "rare" ? (text === "נדיר" ? true : text === "לא נדיר" ? false : null) : text === "כן";
}

export interface ParsedSheet {
  books: LibraryBook[];
  /** headings the file must have and does not */
  missing: string[];
  /** 1-based Excel rows that cannot be imported */
  noId: number[];
  /** fields whose column is not in the file: an import leaves them as they are */
  absent: Field[];
  repeatedIds: number[];
}

/** Reads the sheet's rows (the first one holds the headings) and links works bound together. */
export function parseSheet(rows: Cell[][]): ParsedSheet {
  const headings = (rows[0] ?? []).map((h) => cleanText(h));
  const at = new Map(COLUMNS.map(([heading]) => [heading, headings.indexOf(heading)]));
  const missing = REQUIRED.filter((h) => at.get(h) === -1);
  const out: ParsedSheet = { books: [], missing, noId: [], repeatedIds: [], absent: [] };
  out.absent = COLUMNS.filter(([heading]) => at.get(heading) === -1).map(([, field]) => field);
  if (missing.length) return out;
  const seen = new Set<number>();
  rows.slice(1).forEach((row, i) => {
    if (row.every((c) => cleanText(c) == null)) return;
    const book = { parent_id: null, alias: false } as unknown as Record<string, unknown>;
    for (const [heading, field, kind] of COLUMNS) {
      const col = at.get(heading)!;
      book[field] = col === -1 ? null : readCell(kind, row[col]);
    }
    const b = book as unknown as LibraryBook;
    if (!b.id) out.noId.push(i + 2);
    else if (seen.has(b.id)) out.repeatedIds.push(b.id);
    else {
      seen.add(b.id);
      out.books.push(b);
    }
  });
  linkBound(out.books);
  return out;
}

// ---- Works printed inside another book ("בתוך ספר") ---------------------------------------
// A book with 0 volumes has none of its own. Its host shares its number and is found by, in order:
//   1. the same inbookcode, when exactly one book with volumes has it
//   2. a title that matches the "בתוך ספר" text
//   3. being the only book with volumes at that number
// "מאור עינים - ראה: תורה מאור עינים" is another name for the host, not a work of its own.

const ALIAS = /(?:\s-\s*|^)(?:ראה|עיין)(?![\p{L}\p{N}_])|ראה:/u;

export const isAlias = (title: string | null) => ALIAS.test(title ?? "");

/** Letters and digits only, ignoring ו/י spelling differences (פרושים = פירושים). */
const titleKey = (s: string | null) => (s ?? "").replace(/[^א-תA-Za-z0-9]/g, "").replace(/[וי]/g, "");

export function linkBound(books: LibraryBook[]): void {
  const byCode = new Map<string, LibraryBook[]>();
  for (const b of books) {
    b.parent_id = null;
    b.alias = false;
    if (!b.code) continue;
    const group = byCode.get(b.code);
    if (group) group.push(b);
    else byCode.set(b.code, [b]);
  }

  const parent = new Map<LibraryBook, LibraryBook>();
  for (const group of byCode.values()) {
    const standing = group.filter((b) => b.vols);
    for (const b of group) {
      if (b.vols) continue;
      const sameMark = b.in_book_code ? standing.filter((h) => h.in_book_code === b.in_book_code) : [];
      let host = sameMark.length === 1 ? sameMark[0] : undefined;
      const key = titleKey(b.in_book);
      if (!host && key)
        host = group.find((h) => {
          const other = h === b ? "" : titleKey(h.title);
          return other && (other.startsWith(key) || key.startsWith(other));
        });
      if (!host && standing.length === 1) host = standing[0];
      if (host) parent.set(b, host);
    }
  }

  // A inside B inside C is one volume: everything points at C
  for (const b of books) {
    let host = parent.get(b);
    const seen = new Set([b]);
    while (host && parent.has(host) && !seen.has(host)) {
      seen.add(host);
      host = parent.get(host);
    }
    if (!host || host === b) continue;
    b.parent_id = host.id;
    b.alias = isAlias(b.title);
  }
}

// ---- What changes -------------------------------------------------------------------------

const FIELDS = [...COLUMNS.map(([, field]) => field), "parent_id", "alias"] as (keyof LibraryBook)[];
const same = (a: LibraryBook, b: LibraryBook) => FIELDS.every((f) => (a[f] ?? null) === (b[f] ?? null));

/** `keep`: fields the file does not have, taken from the current book instead of being emptied. */
export function compareBooks(current: LibraryBook[], file: LibraryBook[], keep: Field[] = []) {
  const now = new Map(current.map((b) => [b.id, b]));
  const next = file.map((b) => {
    const old = keep.length ? now.get(b.id) : undefined;
    return old ? { ...b, ...Object.fromEntries(keep.map((f) => [f, old[f]])) } : b;
  });
  const ids = new Set(next.map((b) => b.id));
  const added = next.filter((b) => !now.has(b.id));
  const changed = next.filter((b) => now.has(b.id) && !same(now.get(b.id)!, b));
  return { added, changed, absent: current.filter((b) => !ids.has(b.id)) };
}

const LABELS: Partial<Record<keyof LibraryBook, string>> = {
  code: "מספר קטלוגי",
  title: "שם",
  honorific: "תואר",
  first_name: "שם פרטי",
  family: "שם משפחה",
  nickname: "כינוי",
  in_book_code: "קוד בתוך ספר",
  parent_id: "כרוך בתוך",
  alias: "הפניה",
};
const HEADINGS = new Map<keyof LibraryBook, string>(COLUMNS.map(([heading, field]) => [field, heading]));

/** What each field is called on the page. */
export const BOOK_LABELS = new Map<keyof LibraryBook, string>([
  ...HEADINGS,
  ...(Object.entries(LABELS) as [keyof LibraryBook, string][]),
]);

/** The fields that differ, for showing before an import. */
export function differences(a: LibraryBook, b: LibraryBook) {
  return FIELDS.filter((f) => (a[f] ?? null) !== (b[f] ?? null)).map((f) => ({
    label: BOOK_LABELS.get(f) ?? f,
    from: show(a, f),
    to: show(b, f),
  }));
}

// ---- Report -------------------------------------------------------------------------------

export interface Issue {
  key: string;
  title: string;
  hint: string;
  books: LibraryBook[];
}

/** Rows a librarian should look at. Nothing here blocks an import. */
export function findIssues(books: LibraryBook[]): Issue[] {
  const byCode = new Map<string, LibraryBook[]>();
  for (const b of books)
    if (b.code && b.vols) {
      const group = byCode.get(b.code);
      if (group) group.push(b);
      else byCode.set(b.code, [b]);
    }
  const shared = [...byCode.values()].filter((g) => g.length > 1);
  return [
    {
      key: "no-code",
      title: "בלי מספר קטלוגי",
      hint: "לא מופיעים בחיפוש באתר עד שיקבלו מספר.",
      books: books.filter((b) => !b.code),
    },
    {
      key: "shared-code",
      title: "כמה ספרים באותו מספר",
      hint: "ספרים נפרדים על המדף שיש להם אותו מספר קטלוגי.",
      books: shared.flat().sort((a, b) => a.code!.localeCompare(b.code!) || a.id - b.id),
    },
    {
      key: "no-host",
      title: "כרוכים בתוך ספר שלא נמצא",
      hint: "רשומים עם 0 כרכים, אבל אין באותו מספר ספר שאפשר לשייך אותם אליו.",
      books: books.filter((b) => b.code && b.vols === 0 && !b.parent_id),
    },
    {
      key: "section",
      title: "המדור לא מתאים למספר",
      hint: "המדור או תת-המדור שבקובץ שונים ממה שעולה מהמספר הקטלוגי.",
      books: books.filter(
        (b) =>
          b.code &&
          b.section != null &&
          (b.section !== Number(b.code[0]) || (b.subsection ?? -1) !== Number(b.code.slice(1, 3))),
      ),
    },
    { key: "no-title", title: "בלי שם", hint: "", books: books.filter((b) => b.code && !b.title) },
    {
      key: "no-vols",
      title: "בלי מספר כרכים",
      hint: "לא ברור אם הספר עומד בפני עצמו או כרוך באחר.",
      books: books.filter((b) => b.code && b.vols == null),
    },
  ].filter((i) => i.books.length);
}

// ---- Excel --------------------------------------------------------------------------------

function excelValue(b: LibraryBook, field: keyof LibraryBook): string | number | null {
  const v = b[field];
  if (v == null) return null;
  if (field === "rare") return v ? "נדיר" : "לא נדיר";
  if (typeof v === "boolean") return v ? "כן" : "לא";
  return v;
}
const show = (b: LibraryBook, field: keyof LibraryBook) => String(excelValue(b, field) ?? "ריק");

/** Rows for an Excel sheet, headings first. Importing them again changes nothing. */
export function toSheet(books: LibraryBook[]): (string | number | null)[][] {
  return [COLUMNS.map(([heading]) => heading), ...books.map((b) => COLUMNS.map(([, field]) => excelValue(b, field)))];
}
