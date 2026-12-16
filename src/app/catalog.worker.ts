// Owns the catalog: loads it (IndexedDB first, then Supabase), links bound works and runs every
// search, so typing never competes with the 3D view for the main thread.

import { linkCatalog } from "../lib/catalog";
import { syncBooks, syncSections } from "../lib/data";
import { searchGroups, type SearchHit } from "../lib/search";
import { browseSections, DEFAULT_SECTIONS, placeOf } from "../lib/sections";
import { authorLine } from "../lib/text";
import type { Book, BookCard, BookDetail } from "../lib/types";
import type { WorkerRequest, WorkerResponse } from "./protocol";

const post = (msg: WorkerResponse) => postMessage(msg);

let tree = DEFAULT_SECTIONS;
let groups: Book[] = [];
let byId = new Map<string, Book>();
let last: { key: string; hits: SearchHit[] } = { key: "", hits: [] };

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
    shelfCode: shelf.code,
    place: placeOf(tree, shelf.code),
    shelfVols: shelf.vols || 0,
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

const synced = syncBooks((rows, fresh) => {
  ({ groups, byId } = linkCatalog(rows));
  last = { key: "", hits: [] };
  post({ type: "ready", total: groups.length, sections: browse(), fresh });
}).catch((err: unknown) => post({ type: "error", message: err instanceof Error ? err.message : String(err) }));

onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  if (data.type === "search") {
    const key = `${data.mode}\u0000${data.q}`;
    if (key !== last.key) last = { key, hits: searchGroups(groups, data.q, data.mode) };
    post({
      type: "search",
      seq: data.seq,
      total: last.hits.length,
      items: last.hits.slice(data.offset, data.offset + data.limit).map((h) => toCard(h.group, h.matched)),
    });
  } else {
    // A shared link can point to a book added since the cached catalog.
    if (!byId.has(data.id)) await synced;
    const b = byId.get(data.id);
    post({ type: "book", seq: data.seq, book: b ? toDetail(b) : null });
  }
};
