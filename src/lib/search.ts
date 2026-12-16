// Ranked search over catalog groups.
//
// Ranking inside a field (title or author), best first:
//   100 the whole field equals the query
//    85 the field starts with the query
//    70 the query appears at the start of a word
//    55 every query word is the start of some word in the field
//    45 same, allowing one attached Hebrew prefix letter (ו/ה/ב/ל/מ/ש/כ): "תורה" matches "בתורה"
//    35 the query appears anywhere in the field
//    25 every query word appears somewhere in the field

import type { Book, SearchMode } from "./types";
import { normalizeText, stripFormatting } from "./text";

const PREFIX_LETTER = /^[והבלמשכ]/;

function fieldScore(field: string, q: string, tokens: string[]): number {
  if (!field || !q) return 0;
  if (field === q) return 100;
  if (field.startsWith(q)) return 85;
  if ((" " + field).includes(" " + q)) return 70;
  const words = field.split(" ");
  if (tokens.every((t) => words.some((w) => w.startsWith(t)))) return 55;
  const prefixed = (w: string, t: string) => w.length > t.length && PREFIX_LETTER.test(w) && w.slice(1).startsWith(t);
  if (tokens.every((t) => words.some((w) => w.startsWith(t) || prefixed(w, t)))) return 45;
  if (field.includes(q)) return 35;
  if (tokens.every((t) => field.includes(t))) return 25;
  return 0;
}

function codeScore(code: string, raw: string): number {
  if (!raw) return 0;
  if (code === raw) return 100;
  return code.startsWith(raw) ? 80 : 0;
}

function scoreEntry(e: Book, q: string, tokens: string[], mode: SearchMode): number {
  if (mode === "title") return Math.max(fieldScore(e.nTitle, q, tokens), 0.9 * fieldScore(e.nAliases, q, tokens));
  if (mode === "author") return fieldScore(e.nAuthor, q, tokens);

  // Free text: every word must appear somewhere; title and author matches rank higher.
  const all = `${e.code} ${e.nTitle} ${e.nAliases} ${e.nAuthor} ${e.nOther}`;
  if (!tokens.every((t) => all.includes(t))) return 0;
  return Math.max(
    10,
    fieldScore(e.nTitle, q, tokens),
    0.9 * fieldScore(e.nAliases, q, tokens),
    0.95 * fieldScore(e.nAuthor, q, tokens),
  );
}

export interface SearchHit {
  group: Book;
  score: number;
  matched: Set<Book>;
}

/** A group matches if its host or any work bound in it matches; matched works are reported for marking. */
export function searchGroups(groups: Book[], rawQuery: string, mode: SearchMode = "all"): SearchHit[] {
  const raw = stripFormatting(rawQuery).trim();
  if (!raw) return [];
  if (mode === "code" || mode === "all") {
    const range = /^(\d{3}(?:\.\d+)?)\s*[-\u2013\u2014־]\s*(\d{3}(?:\.\d+)?)$/.exec(raw);
    const code = raw.replace(/^(\d{3})(\d{1,2})$/, "$1.$2");
    if (range || mode === "code" || /^\d{1,3}(?:\.\d*)?$/.test(code)) {
      // In thousandths, so decimals compare exactly. An end covers all that starts with it: -145 takes
      // in 145.99, and -560.49 also 560.495
      const thousandths = (x: string) => Math.round(Number(x) * 1000);
      const start = thousandths(range?.[1] ?? "");
      const end = thousandths(range?.[2] ?? "") + 10 ** (3 - Math.min(3, range?.[2]!.split(".")[1]?.length ?? 0));
      const score = (b: Book) => {
        if (!range) return codeScore(b.code, code);
        const n = thousandths(b.code);
        return n >= start && n < end ? 80 : 0;
      };
      // Bound works share their volume's number, so finding them all says nothing about any of them
      return collectHits(groups, score).map((h) => ({ ...h, matched: new Set() }));
    }
  }
  const q = normalizeText(raw);
  if (!q) return [];
  const tokens = [...new Set(q.split(" "))];
  const hits = collectHits(groups, (b) => scoreEntry(b, q, tokens, mode));
  if (!hits.length && /^[a-z]{3,}$/i.test(raw)) {
    const keys = "abcdefghijklmnopqrstuvwxyz";
    const letters = "שנבגקכעיןחלךצמםפ/רדאוה'סטז";
    const hebrew = raw.toLowerCase().replace(/[a-z]/g, (c) => letters[keys.indexOf(c)]!);
    return searchGroups(groups, hebrew, mode);
  }
  return hits;
}

function collectHits(groups: Book[], score: (book: Book) => number): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const group of groups) {
    let best = score(group);
    const matched = new Set<Book>();
    for (const sub of group.subs) {
      const s = score(sub);
      if (s > 0) {
        matched.add(sub);
        best = Math.max(best, s);
      }
    }
    if (best > 0) hits.push({ group, score: best, matched });
  }
  return hits.sort(
    (a, b) => b.score - a.score || a.group.code.localeCompare(b.group.code) || a.group.index - b.group.index,
  );
}
