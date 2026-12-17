// Owns the catalog: loads it (IndexedDB first, then Supabase), links bound works and runs every
// search, so typing never competes with the 3D view for the main thread.

import { linkCatalog } from "../lib/catalog";
import { syncBooks, syncReferrals, syncSections } from "../lib/data";
import { follow, hints, type Also, type Referral } from "../lib/referrals";
import {
  inRange,
  mergeHits,
  neighbors,
  numberQuery,
  searchGroups,
  type NumberQuery,
  type SearchHit,
} from "../lib/search";
import { browseSections, DEFAULT_SECTIONS, placeOf } from "../lib/sections";
import { authorLine } from "../lib/text";
import type { Book, BookCard, BookDetail, RawBook, SearchMode } from "../lib/types";
import type { SearchResult, WorkerRequest, WorkerResponse } from "./protocol";

const post = (msg: WorkerResponse) => postMessage(msg);

let tree = DEFAULT_SECTIONS;
let groups: Book[] = [];
let byId = new Map<string, Book>();
let raw: RawBook[] = [];
let referrals: Referral[] = [];
let last: { key: string; hits: SearchHit[]; also: Also[] } = { key: "", hits: [], also: [] };

function toCard(b: Book, matched: Set<Book> = new Set()): BookCard {
  return {
    id: b.id,
    code: b.code,
    title: b.title || "ללא כותר",
    author: authorLine(b),
    inBook: b.in_book,
    contributors: b.contributors,
    meta: [b.publisher, b.year].filter(Boolean).join(", ") || undefined,
    vols: b.vols,
    copies: b.copies,
    hasNotes: !!b.notes,
    rare: !!(b.rare || b.host?.rare),
    subs: b.subs.map((s) => ({
      id: s.id,
      title: s.title || "ללא כותר",
      author: authorLine(s),
      match: matched.has(s),
    })),
  };
}

function toDetail(b: Book): BookDetail {
  const shelf = b.host || b;
  return {
    // Opened from a search: what it found stays on top
    ...toCard(b, last.hits.find((h) => h.group === b)?.matched),
    notes: b.notes,
    city: b.city,
    host: b.host ? { id: b.host.id, title: b.host.title || "", code: b.host.code, vols: b.host.vols } : undefined,
    english: !!shelf.english,
    shelfCode: shelf.code,
    place: placeOf(tree, shelf.code),
    shelfVols: shelf.vols || 0,
  };
}

const everything = (): SearchHit[] =>
  groups
    .toSorted((a, b) => a.code.localeCompare(b.code) || a.index - b.index)
    .map((group) => ({ group, score: 1, matched: new Set<Book>() }));

/** What to say about a catalog number besides the books that have it. */
function numberInfo(number: NumberQuery): SearchResult["number"] {
  if (number.range || !/^\d{3}/.test(number.code)) return undefined;
  const { code, full } = number;
  const short = /^(\d{3})\.([1-9])$/.exec(code);
  const maybe = short && `${short[1]}.0${short[2]}`;
  return {
    code,
    full,
    place: full ? placeOf(tree, code) : placeOf(tree, `${code.slice(0, 3)}.00`).slice(0, 2),
    near: full ? neighbors(groups, code).map((g) => toCard(g)) : [],
    maybe: maybe && groups.some((g) => g.code === maybe) ? maybe : undefined,
  };
}

const browse = () =>
  browseSections(
    tree,
    groups.map((g) => g.code),
  );

syncSections((now) => {
  tree = now.tree;
  if (groups.length) post({ type: "sections", sections: browse() });
}).catch((err: unknown) => console.warn("sections:", err)); // the built-in list stays

function link(fresh: boolean) {
  ({ groups, byId } = linkCatalog(raw, referrals));
  last = { key: "", hits: [], also: [] };
  post({ type: "ready", total: groups.length, sections: browse(), fresh });
}

const sync = () =>
  syncBooks((rows, fresh) => {
    raw = rows;
    link(fresh);
  });
const synced = sync().catch((err: unknown) =>
  post({ type: "error", message: err instanceof Error ? err.message : String(err) }),
);

syncReferrals((rows) => {
  referrals = rows;
  if (groups.length) link(true);
}).then(
  () => post({ type: "marks" }),
  (err: unknown) => console.warn("referrals:", err), // searching works without them
);

/** What was typed, and what the referrals add to it. */
function search(q: string, mode: SearchMode): Pick<typeof last, "hits" | "also"> {
  if (!q) return { hits: everything(), also: [] };
  const own = searchGroups(groups, q, mode);
  // A number is an address, and a title is not an author's name
  if (mode === "code" || (numberQuery(q, mode) && own.length)) return { hits: own, also: [] };
  const { queries, also } = follow(q, referrals, mode !== "author");
  if (!queries.length) return { hits: own, also };
  return { hits: mergeHits([own, ...queries.map((x) => searchGroups(groups, x, mode))]), also };
}

onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  if (data.type === "search") {
    const key = `${data.mode}\u0000${data.q}`;
    if (key !== last.key) last = { key, ...search(data.q, data.mode) };
    const query = numberQuery(data.q, data.mode);
    // "613" with no such catalog number was searched as a word
    const byNumber =
      !!query &&
      (data.mode === "code" || !/^\d{1,3}$/.test(query.code) || groups.some((g) => g.code.startsWith(query.code)));
    const inside = data.scope && !byNumber ? inRange(data.scope) : null;
    const hits = inside ? last.hits.filter((h) => inside(h.group.code)) : last.hits;
    post({
      type: "search",
      seq: data.seq,
      total: hits.length,
      items: hits.slice(data.offset, data.offset + data.limit).map((h) => toCard(h.group, h.matched)),
      all: last.hits.length,
      counts: data.among.map((range) => {
        const test = inRange(range);
        return hits.reduce((n, h) => n + Number(test(h.group.code)), 0);
      }),
      byNumber,
      also: last.also,
      hints: byNumber || data.offset || data.mode === "author" ? [] : hints(data.q, referrals),
      number: byNumber ? numberInfo(query!) : undefined,
    });
  } else if (data.type === "refresh") {
    await sync().catch((err: unknown) => console.warn("catalog:", err));
  } else {
    // A shared link can point to a book added since the cached catalog.
    if (!byId.has(data.id)) await synced;
    const b = byId.get(data.id);
    post({ type: "book", seq: data.seq, book: b ? toDetail(b) : null });
  }
};
