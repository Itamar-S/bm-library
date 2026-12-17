// What the catalog cards called "X ראה Y": another name for a book, or another way to write a word.
// A search follows them by itself and shows both, what was typed and what it refers to.

import { normalizeText } from "./text";

export interface Referral {
  id: number;
  /** name: the whole search is `word`. word: inside any search, in both directions */
  kind: "name" | "word";
  word: string;
  /** what to search for as well */
  target?: string;
  /** the book this is a name of, and its title */
  book?: string;
  title?: string;
}

/** One referral that a search followed. */
export interface Also {
  word: string;
  to: string;
  /** there is nothing more to search for: it is this book */
  book?: string;
}

const MOST = 6; // other ways to write one search
const HINTS = 3;

/** The words of `text` with each place where `from` stands replaced. Null when it is not there. */
function swap(text: string, from: string, to: string): string | null {
  const padded = ` ${text} `;
  return padded.includes(` ${from} `) ? padded.replaceAll(` ${from} `, ` ${to} `).trim() : null;
}

const shown = (r: Referral): Also => ({
  word: r.word,
  to: r.target ?? r.title ?? "",
  ...(r.target ? {} : { book: r.book }),
});

/** Other searches to add to this one, and the referrals to tell the reader about. */
export function follow(query: string, referrals: Referral[], names = true): { queries: string[]; also: Also[] } {
  const q = normalizeText(query);
  const out = new Set([q]);
  const also: Also[] = [];
  if (!q) return { queries: [], also };
  for (const r of names ? referrals : [])
    if (r.kind === "name" && normalizeText(r.word) === q) {
      also.push(shown(r));
      if (r.target) out.add(normalizeText(r.target));
    }
  const spellings = referrals
    .filter((r) => r.kind === "word")
    .map((r) => [normalizeText(r.word), normalizeText(r.target)] as const)
    .filter(([a, b]) => a && b && a !== b);
  // Sets keep taking in what is added while they are walked: one word may lead to another
  for (const text of out)
    for (const [a, b] of spellings)
      for (const other of [swap(text, a, b), swap(text, b, a)]) if (other && out.size <= MOST) out.add(other);
  out.delete(q);
  return { queries: [...out], also };
}

/** Names that start with what was typed so far. */
export function hints(query: string, referrals: Referral[]): Also[] {
  const q = normalizeText(query);
  if (q.length < 3) return [];
  return referrals
    .filter((r) => r.kind === "name" && normalizeText(r.word).startsWith(q) && normalizeText(r.word) !== q)
    .slice(0, HINTS)
    .map(shown);
}
