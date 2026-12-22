// The people who may borrow: reading the Excel list, finding who in it is already known, and the
// order of groups. A group is a year group written in Hebrew letters ("נ") or anything else (staff,
// graduates, neighbours).

import { cleanText, type Cell } from "./books";
import { normalizeText } from "./text";

export interface Person {
  id: number;
  family: string;
  first_name: string;
  group: string | null;
  /** which year of study, as written */
  shiur: string | null;
  /** only the librarian receives it */
  phone?: string | null;
  /** no return dates and no notice about the amount; only the librarian receives it */
  unlimited?: boolean;
}
export type PersonRow = Omit<Person, "id" | "phone" | "unlimited"> & { phone: string | null };

export const fullName = (p: Pick<Person, "family" | "first_name">) => `${p.first_name} ${p.family}`.trim();
/** As in a list sorted by family name. */
export const listName = (p: Pick<Person, "family" | "first_name">) => `${p.family} ${p.first_name}`.trim();

// ---- Groups

const LETTERS: Record<string, number> = { א: 1, ב: 2, ג: 3, ד: 4, ה: 5, ו: 6, ז: 7, ח: 8, ט: 9, י: 10, כ: 20, ל: 30, מ: 40, נ: 50, ס: 60, ע: 70, פ: 80, צ: 90, ק: 100 }; // prettier-ignore

/** "נ", "מ\"ט", "מחזור נ'" and "50" as a number; null for a group that is not a year group. */
export function yearGroup(name: string | null): number | null {
  const text = (name ?? "").replace(/^\s*מחזור\s+/, "").replace(/['"׳״\s]/g, "");
  if (/^\d{1,3}$/.test(text)) return Number(text);
  const values = [...text].map((c) => LETTERS[c]);
  if (!values.length || values.length > 3 || values.includes(undefined)) return null;
  const numbers = values as number[];
  // Letters of a number go down (ט"ו and ט"ז too); words rarely do
  return numbers.every((v, i) => !i || v < numbers[i - 1]!) ? numbers.reduce((a, b) => a + b, 0) : null;
}

/** "נ" -> "מחזור נ" */
export const groupLabel = (name: string | null) =>
  !name ? "ללא קבוצה" : yearGroup(name) !== null && !name.includes("מחזור") ? `מחזור ${name}` : name;

/** Groups that follow from the loans: their members change by themselves. */
export const LATE = "מאחרים בהחזרה";
export const HEAVY = "מעל הכמות";

/** How a message reached the person who reads it. */
export function sentTo(everyone: boolean, via?: string | null): string {
  if (everyone) return "הודעה לכולם";
  if (via === undefined) return "הודעה"; // a database without 20261218090000_message_groups.sql
  if (!via) return "הודעה אישית";
  if (via === LATE) return `הודעה ל${LATE}`;
  if (via === HEAVY) return `הודעה למי ש${HEAVY}`;
  return `${via.includes(", ") ? "הודעה לקבוצות" : "הודעה לקבוצה"}: ${via}`;
}

/** Groups with a word that starts like each word of the query; "מט" finds מחזור מ"ט. */
export function groupMatches(label: string, query: string): boolean {
  const words = normalizeText(query).split(" ").filter(Boolean);
  const name = normalizeText(label).split(" ");
  return !!words.length && words.every((w) => name.some((x) => x.startsWith(w)));
}

/** Year groups from the newest, then the others by name, then people without a group. */
export function compareGroups(a: string | null, b: string | null): number {
  if (!a || !b) return Number(!a) - Number(!b);
  const [x, y] = [yearGroup(a), yearGroup(b)];
  if (x !== null && y !== null) return y - x || a.localeCompare(b, "he");
  if (x !== null || y !== null) return x !== null ? -1 : 1;
  return a.localeCompare(b, "he");
}

const groupKey = (name: string | null) => {
  const n = yearGroup(name);
  return n === null ? normalizeText(name) : `#${n}`;
};

export function byGroup<T extends Pick<Person, "family" | "first_name" | "group">>(
  people: T[],
  empty: string[] = [],
): { name: string | null; people: T[] }[] {
  const groups = new Map<string | null, T[]>(empty.map((name) => [name, []]));
  for (const p of people) {
    const list = groups.get(p.group);
    if (list) list.push(p);
    else groups.set(p.group, [p]);
  }
  return [...groups]
    .sort(([a], [b]) => compareGroups(a, b))
    .map(([name, list]) => ({ name, people: list.toSorted((a, b) => listName(a).localeCompare(listName(b), "he")) }));
}

/** Every word of the query starts a word of the name. */
export function findPeople<T extends Pick<Person, "family" | "first_name">>(people: T[], query: string): T[] {
  const words = normalizeText(query).split(" ").filter(Boolean);
  if (!words.length) return [];
  return people
    .filter((p) => {
      const name = normalizeText(listName(p)).split(" ");
      return words.every((w) => name.some((x) => x.startsWith(w)));
    })
    .toSorted((a, b) => listName(a).localeCompare(listName(b), "he"));
}

// ---- Excel

export const PEOPLE_COLUMNS = [
  ["שם משפחה", "family", 18],
  ["שם פרטי", "first_name", 18],
  ["טלפון", "phone", 16],
  ["מחזור", "group", 12],
  ["שיעור", "shiur", 8],
] as const;
type Field = (typeof PEOPLE_COLUMNS)[number][1];

/** Kept as written. Only an Israeli mobile number that lost its first zero to Excel gets it back. */
export function readPhone(v: Cell): string | null {
  const text = cleanText(v);
  return text && /^5\d{8}$/.test(text) ? `0${text}` : text;
}
const digits = (phone: string | null | undefined) => (phone ?? "").replace(/\D/g, "").slice(-9);

export interface PeopleSheet {
  rows: PersonRow[];
  missing: string[];
  /** fields whose column is not in the file */
  absent: Field[];
  /** rows that say the same person twice */
  repeated: number;
  /** same name and group, different phone: perhaps two people */
  alike: PersonRow[];
}

export function parsePeople(sheet: Cell[][]): PeopleSheet {
  const at = sheet.findIndex((r) => r.some((c) => cleanText(c) === "שם משפחה"));
  const headings = (sheet[at] ?? []).map((h) => cleanText(h));
  const col = Object.fromEntries(PEOPLE_COLUMNS.map(([h, f]) => [f, headings.indexOf(h)])) as Record<Field, number>;
  const missing = PEOPLE_COLUMNS.filter(([, f]) => ["family", "first_name", "group"].includes(f) && col[f] === -1);
  const out: PeopleSheet = { rows: [], missing: missing.map(([h]) => h), absent: [], repeated: 0, alike: [] };
  out.absent = PEOPLE_COLUMNS.filter(([, f]) => col[f] === -1).map(([, f]) => f);
  if (missing.length) return out;
  const spelling = new Map<string, string>(); // one way to write each group
  const seen = new Map<string, PersonRow[]>();
  for (const cells of sheet.slice(at + 1)) {
    const text = (f: Field) => cleanText(cells[col[f]]);
    let group = text("group");
    if (group) {
      const key = groupKey(group);
      if (!spelling.has(key)) spelling.set(key, group);
      group = spelling.get(key)!;
    }
    const row: PersonRow = {
      family: text("family") ?? "",
      first_name: text("first_name") ?? "",
      phone: readPhone(cells[col.phone]),
      group,
      shiur: text("shiur"),
    };
    if (!row.family && !row.first_name) continue;
    const twins = seen.get(personKey(row)) ?? [];
    if (twins.some((t) => digits(t.phone) === digits(row.phone))) {
      out.repeated++;
      continue;
    }
    if (twins.length) out.alike.push(...(twins.length === 1 ? twins : []), row);
    seen.set(personKey(row), [...twins, row]);
    out.rows.push(row);
  }
  return out;
}

export const toPeopleSheet = (people: Person[]): (string | null)[][] => [
  PEOPLE_COLUMNS.map(([h]) => h),
  ...people.map((p) => PEOPLE_COLUMNS.map(([, f]) => p[f] ?? null)),
];

// ---- Who is already known

const nameKey = (p: Pick<Person, "family" | "first_name">) =>
  `${normalizeText(p.family)}|${normalizeText(p.first_name)}`;
const personKey = (p: PersonRow | Person) => `${nameKey(p)}|${groupKey(p.group)}`;

export interface Change {
  from: Person;
  to: Person;
}
export interface PeopleMatch {
  added: PersonRow[];
  changed: Change[];
  /** Same name in another group: perhaps the same person, who moved. `samePhone` says it likely is. */
  moved: (Change & { row: PersonRow; samePhone: boolean })[];
  same: number;
  absent: Person[];
}

/**
 * A person is known by name and group. An empty phone in the file does not erase one that is known,
 * and a column the file does not have changes nothing.
 */
export function matchPeople(current: Person[], groups: string[], sheet: PeopleSheet): PeopleMatch {
  const out: PeopleMatch = { added: [], changed: [], moved: [], same: 0, absent: [] };
  const known = new Map(groups.map((g) => [groupKey(g), g]));
  const rows = sheet.rows.map((r) => ({ ...r, group: r.group && (known.get(groupKey(r.group)) ?? r.group) }));
  const free = new Set(current);
  const index = (key: (p: Person) => string) => {
    const map = new Map<string, Person[]>();
    for (const p of free) map.set(key(p), [...(map.get(key(p)) ?? []), p]);
    return map;
  };
  const apply = (from: Person, row: PersonRow): Change => ({
    from,
    to: {
      id: from.id,
      ...row,
      phone: row.phone ?? from.phone ?? null,
      ...(sheet.absent.includes("shiur") ? { shiur: from.shiur } : {}),
    },
  });

  const exact = index(personKey);
  const left: PersonRow[] = [];
  for (const row of rows) {
    const options = (exact.get(personKey(row)) ?? []).filter((p) => free.has(p));
    const from = options.find((p) => row.phone && digits(p.phone) === digits(row.phone)) ?? options[0];
    if (!from) {
      left.push(row);
      continue;
    }
    free.delete(from);
    const change = apply(from, row);
    const fields = PEOPLE_COLUMNS.map(([, f]) => f);
    if (fields.some((f) => (change.to[f] || null) !== (from[f] || null))) out.changed.push(change);
    else out.same++;
  }

  const names = index(nameKey);
  for (const row of left) {
    const options = (names.get(nameKey(row)) ?? []).filter((p) => free.has(p));
    const samePhone = (p: Person) => !!row.phone && digits(p.phone) === digits(row.phone);
    const from = options.find(samePhone) ?? (options.length === 1 ? options[0] : undefined);
    if (!from) {
      out.added.push(row);
      continue;
    }
    free.delete(from);
    out.moved.push({ ...apply(from, row), row, samePhone: samePhone(from) });
  }
  out.absent = [...free];
  return out;
}
