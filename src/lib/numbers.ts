// Which numbers are free. A place on the shelves is a sub-section or, when it is divided, one of its
// parts. Numbers run from .01 to .99 in each three-digit number; .00 is never suggested, because the
// library uses it only here and there, but it can be typed.

import { partRanges, type SectionTree } from "./sections";
import { compressNumbers } from "./text";

export interface Place {
  name: string;
  /** "560.30" */
  start: string;
  end: string;
  /** how it is written in a list: "120", "145-147" or "560.30-560.49" */
  range: string;
}

/** Every place in a section, in order. */
export function placesOf(tree: SectionTree, section: number): Place[] {
  return (tree.find((s) => s.n === section)?.subs ?? []).flatMap((sub) => {
    const parts = partRanges(sub);
    if (parts.length) return parts.map((p) => ({ ...p, range: `${p.start}-${p.end}` }));
    const range = sub.from === sub.to ? `${sub.from}` : `${sub.from}-${sub.to}`;
    return [{ name: sub.name, start: `${sub.from}.00`, end: `${sub.to}.99`, range }];
  });
}

const whole = (code: string) => Number(code.slice(0, 3));

export function freeNumbers(start: string, end: string, taken: (code: string) => boolean): string[] {
  const free: string[] = [];
  for (let n = whole(start); n <= whole(end); n++)
    for (let i = 1; i < 100; i++) {
      const code = `${n}.${String(i).padStart(2, "0")}`;
      if (code >= start && code <= end && !taken(code)) free.push(code);
    }
  return free;
}

export interface Suggestion {
  /** free numbers in the place itself, in order */
  free: string[];
  /** When it is full: where it goes on. `place`: another place with the same name; without it, the
   *  next number, which belongs to no sub-section yet. */
  next?: { code: string; place?: Place };
}

export function suggest(tree: SectionTree, at: Place, taken: (code: string) => boolean): Suggestion {
  const free = freeNumbers(at.start, at.end, taken);
  if (free.length) return { free };
  const section = Math.floor(whole(at.start) / 100);
  const places = placesOf(tree, section);
  for (const place of places) {
    if (place.start <= at.end || place.name !== at.name) continue;
    const code = freeNumbers(place.start, place.end, taken)[0];
    if (code) return { free, next: { code, place } };
  }
  // The numbers right after it, as long as no sub-section holds them
  const after = places.find((p) => p.start > at.end);
  const limit = after ? whole(after.start) : section * 100 + 100;
  for (let n = whole(at.end) + 1; n < limit; n++) {
    const code = freeNumbers(`${n}.00`, `${n}.99`, taken)[0];
    if (code) return { free, next: { code } };
  }
  return { free };
}

/** "120: 63, 65-99" */
export function writeFree(codes: string[]): string {
  const by = new Map<number, number[]>();
  for (const c of codes) by.set(whole(c), [...(by.get(whole(c)) ?? []), Number(c.slice(4))]);
  return [...by].map(([n, list]) => `${n}: ${compressNumbers(list)}`).join(" · ");
}
