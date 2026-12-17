// Links books bound together in one volume and prepares search fields.
//
// Each returned "group" is a book that stands on the shelf by itself (the host), with:
//   subs    - works printed inside it ("בתוך ספר"), in catalog order
//   aliases - other names that point to it ("... - ראה: ..."), used only for searching

import type { Book, RawBook } from "./types";
import type { Referral } from "./referrals";
import { authorLine, normalizeText } from "./text";

export function linkCatalog(
  raw: RawBook[],
  referrals: Referral[] = [],
): {
  entries: Book[];
  groups: Book[];
  byId: Map<string, Book>;
} {
  const entries: Book[] = raw.map((b, index) => ({
    ...b,
    index,
    host: null,
    subs: [],
    aliases: [],
    nTitle: normalizeText(b.title),
    nAuthor: normalizeText(`${authorLine(b)} ${b.contributors || ""}`),
    nOther: normalizeText(`${b.publisher || ""} ${b.notes || ""} ${b.in_book || ""}`),
    nAliases: "",
  }));
  const byId = new Map(entries.map((b) => [b.id, b]));

  for (const b of entries) {
    const host = b.parent != null ? byId.get(b.parent) : undefined;
    if (host && host !== b) {
      b.host = host;
      (b.alias ? host.aliases : host.subs).push(b);
    }
  }
  for (const b of entries) b.nAliases = b.aliases.map((a) => a.nTitle).join(" ");
  for (const r of referrals) {
    const b = r.book ? byId.get(r.book) : undefined;
    if (b) b.nAliases = `${b.nAliases} ${normalizeText(r.word)}`.trim();
  }

  const groups = entries.filter((b) => !b.host).sort((a, b) => a.code.localeCompare(b.code) || a.index - b.index);
  return { entries, groups, byId };
}

/**
 * Every (code, volume) on the shelves, sorted: a multi-volume set gives one item per volume.
 * The mapping page uses it to suggest where the next shelf starts, so rare books and books in
 * English, which stand elsewhere, are left out.
 */
export function shelfIndex(raw: RawBook[]): { code: string; vol: number | null }[] {
  const elsewhere = new Set(raw.filter((b) => b.rare || b.english).map((b) => b.id));
  const seen = new Set<string>();
  const out: { code: string; vol: number | null }[] = [];
  for (const b of raw) {
    if (elsewhere.has(b.id) || (b.parent && elsewhere.has(b.parent))) continue;
    const vols = b.vols && b.vols > 1 ? Array.from({ length: b.vols }, (_, i) => i + 1) : [null];
    for (const vol of vols) {
      const key = `${b.code}|${vol}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ code: b.code, vol });
    }
  }
  return out.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : (a.vol ?? 0) - (b.vol ?? 0)));
}
