// The library's classification. A section (מדור) is the first digit of a book's number. Inside it a
// sub-section (תת-מדור) holds one three-digit number or several in a row, and can be divided further
// into parts, each running from its first number up to the next part. Numbers that no sub-section
// holds are shown as unassigned, never guessed.
//
// The librarian edits the tree; every change is a new version in the database. The tree in
// sections-default.json is the library's own list and stands in until the database answers.

import defaults from "./sections-default.json";
import type { Section } from "./types";

export interface Part {
  /** "560.30" */
  start: string;
  name: string;
}
export interface SubSection {
  from: number;
  to: number;
  name: string;
  parts: Part[];
}
export interface SectionDef {
  n: number;
  name: string;
  subs: SubSection[];
}
export type SectionTree = SectionDef[];

export const DEFAULT_SECTIONS = defaults as SectionTree;

const numbers = (from: number, to: number) => (from === to ? `${from}` : `${from}-${to}`);
const firstCode = (n: number) => `${n}.00`;

/** The code just before this one: 560.50 -> 560.49, 561.00 -> 560.99 */
const before = (code: string) => {
  const whole = Number(code.slice(0, 3));
  const rest = code.slice(4);
  return Number(rest) === 0 ? `${whole - 1}.99` : `${whole}.${String(Number(rest) - 1).padStart(rest.length, "0")}`;
};

/** The parts with their ranges. What comes before the first part keeps the sub-section's own name. */
export function partRanges(sub: SubSection): { name: string; start: string; end: string }[] {
  if (!sub.parts.length) return [];
  const all =
    sub.parts[0]!.start === firstCode(sub.from)
      ? sub.parts
      : [{ start: firstCode(sub.from), name: sub.name }, ...sub.parts];
  return all.map((p, i) => ({
    name: p.name,
    start: p.start,
    end: i + 1 < all.length ? before(all[i + 1]!.start) : `${sub.to}.99`,
  }));
}

const partAt = (sub: SubSection, code: string) => partRanges(sub).findLast((p) => p.start <= code);

/** Names from the section down to the part a number belongs to. */
export function placeOf(tree: SectionTree, code: string): string[] {
  const n = Number(code.slice(0, 3));
  const section = tree.find((s) => s.n === Math.floor(n / 100));
  const sub = section?.subs.find((s) => s.from <= n && n <= s.to);
  const part = sub && partAt(sub, code);
  return [section?.name, sub?.name, part && part.name !== sub.name ? part.name : undefined].filter(
    (x) => x !== undefined,
  );
}

/** Books per sub-section and part, with the numbers no sub-section holds. `codes`: one per book. */
export function countBooks(tree: SectionTree, codes: string[]) {
  const perNumber = new Map<number, string[]>();
  for (const code of codes) {
    const n = Number(code.slice(0, 3));
    const list = perNumber.get(n);
    if (list) list.push(code);
    else perNumber.set(n, [code]);
  }
  const held = new Set<number>();
  return tree.map((section) => {
    const subs = section.subs.map((sub) => {
      const own: string[] = [];
      for (let n = sub.from; n <= sub.to; n++) {
        held.add(n);
        own.push(...(perNumber.get(n) ?? []));
      }
      const parts = partRanges(sub).map((p) => ({ ...p, count: 0 }));
      if (parts.length) for (const code of own) parts.findLast((p) => p.start <= code)!.count++;
      return { sub, count: own.length, parts };
    });
    const loose = [...perNumber]
      .filter(([n]) => Math.floor(n / 100) === section.n && !held.has(n))
      .map(([n, list]) => ({ n, count: list.length }))
      .sort((a, b) => a.n - b.n);
    return { section, subs, loose };
  });
}

/** What visitors browse: only what holds books. */
export function browseSections(tree: SectionTree, codes: string[]): Section[] {
  const sum = (list: { count: number }[]) => list.reduce((total, x) => total + x.count, 0);
  return countBooks(tree, codes)
    .map(({ section, subs, loose }): Section => {
      const children = subs.map(({ sub, count, parts }): Section => {
        const range = numbers(sub.from, sub.to);
        const inner = parts
          .filter((p) => p.count)
          .map((p) => ({ key: p.start, label: p.name, count: p.count, range: `${p.start}-${p.end}` }));
        return { key: range, label: sub.name, count, range, ...(inner.length > 1 ? { children: inner } : {}) };
      });
      if (loose.length)
        children.push({
          key: `loose-${section.n}`,
          label: "לא משויכים לתת-מדור",
          count: sum(loose),
          children: loose.map(({ n, count }) => ({ key: `${n}`, label: `מספר ${n}`, count, range: `${n}` })),
        });
      return {
        key: `${section.n}`,
        label: section.name,
        count: sum(children),
        range: numbers(section.n * 100, section.n * 100 + 99),
        children: children.filter((c) => c.count),
      };
    })
    .filter((s) => s.count);
}

// ---- Editing. Each function returns a new tree ---------------------------------------------

export const subRange = (sub: SubSection) => numbers(sub.from, sub.to);

const withSubs = (tree: SectionTree, n: number, subs: SubSection[]): SectionTree =>
  tree.map((s) => (s.n === n ? { ...s, subs: subs.toSorted((a, b) => a.from - b.from) } : s));
const subsOf = (tree: SectionTree, n: number) => tree.find((s) => s.n === n)!.subs;

export const renameSection = (tree: SectionTree, n: number, name: string): SectionTree =>
  tree.map((s) => (s.n === n ? { ...s, name } : s));

/** Replaces the sub-section that starts at `from`, or adds one when `from` is null. */
export function putSub(tree: SectionTree, n: number, from: number | null, sub: SubSection): SectionTree {
  const rest = subsOf(tree, n).filter((s) => s.from !== from);
  return withSubs(tree, n, [...rest, { ...sub, parts: sub.parts.toSorted((a, b) => (a.start < b.start ? -1 : 1)) }]);
}

export const removeSub = (tree: SectionTree, n: number, from: number): SectionTree =>
  withSubs(
    tree,
    n,
    subsOf(tree, n).filter((s) => s.from !== from),
  );

/** Joins a sub-section with the next one. Different names stay, as parts. */
export function mergeNext(tree: SectionTree, n: number, from: number): SectionTree {
  const subs = subsOf(tree, n);
  const i = subs.findIndex((s) => s.from === from);
  const [a, b] = [subs[i]!, subs[i + 1]!];
  const named = (s: SubSection): Part[] =>
    partRanges(s).length
      ? partRanges(s).map(({ start, name }) => ({ start, name }))
      : [{ start: firstCode(s.from), name: s.name }];
  const parts = [...named(a), ...named(b)].filter((p, k, all) => p.name !== all[k - 1]?.name);
  const merged = { from: a.from, to: b.to, name: a.name, parts: parts.length > 1 ? parts : [] };
  return withSubs(tree, n, [...subs.slice(0, i), merged, ...subs.slice(i + 2)]);
}

/** One sub-section per number again, each named after the part it starts in. */
export function splitSub(tree: SectionTree, n: number, from: number): SectionTree {
  const subs = subsOf(tree, n);
  const sub = subs.find((s) => s.from === from)!;
  const pieces: SubSection[] = [];
  for (let k = sub.from; k <= sub.to; k++) {
    const name = partAt(sub, firstCode(k))?.name ?? sub.name;
    const inside = sub.parts.filter((p) => Number(p.start.slice(0, 3)) === k && p.start !== firstCode(k));
    pieces.push({ from: k, to: k, name, parts: inside.length ? [{ start: firstCode(k), name }, ...inside] : [] });
  }
  return withSubs(tree, n, [...subs.filter((s) => s !== sub), ...pieces]);
}

/** What stops a tree from being saved, in words, or null. The database checks the same rules. */
export function treeProblem(tree: SectionTree): string | null {
  for (const section of tree) {
    if (!section.name.trim()) return "לכל מדור צריך להיות שם.";
    let last = section.n * 100 - 1;
    for (const sub of section.subs) {
      const range = subRange(sub);
      if (!sub.name.trim()) return `חסר שם לתת-מדור ${range}.`;
      if (!Number.isInteger(sub.from) || !Number.isInteger(sub.to) || sub.from > sub.to) return "הטווח לא תקין.";
      if (sub.from < section.n * 100 || sub.to > section.n * 100 + 99)
        return `המספרים במדור הזה הם ${section.n}00 עד ${section.n}99.`;
      if (sub.from <= last) return `המספר ${sub.from} כבר שייך לתת-מדור אחר.`;
      last = sub.to;
      let previous = "";
      for (const p of sub.parts) {
        if (!p.name.trim()) return `חסר שם לטווח שמתחיל ב-${p.start}.`;
        if (!/^\d{3}\.\d{2,3}$/.test(p.start)) return `"${p.start}" הוא לא מספר קטלוגי. צריך למשל ${sub.from}.30.`;
        const n = Number(p.start.slice(0, 3));
        if (n < sub.from || n > sub.to) return `${p.start} נמצא מחוץ לתת-המדור ${range}.`;
        if (p.start <= previous) return `יש שני טווחים שמתחילים ב-${p.start}.`;
        previous = p.start;
      }
    }
  }
  return null;
}
