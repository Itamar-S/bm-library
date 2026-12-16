// Owns the catalog: loads it (IndexedDB first, then Supabase), links bound works and runs every
// search, so typing never competes with the 3D view for the main thread.

import { linkCatalog } from "../lib/catalog";
import { syncBooks } from "../lib/data";
import { searchGroups, type SearchHit } from "../lib/search";
import { SECTION_NAMES } from "../lib/sections";
import { authorLine } from "../lib/text";
import type { Book, BookCard, BookDetail, Section } from "../lib/types";
import type { WorkerRequest, WorkerResponse } from "./protocol";

const post = (msg: WorkerResponse) => postMessage(msg);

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
    ...toCard(b),
    notes: b.notes,
    city: b.city,
    host: b.host ? { id: b.host.id, title: b.host.title || "", code: b.host.code, vols: b.host.vols } : undefined,
    shelfCode: shelf.code,
    shelfVols: shelf.vols || 0,
  };
}

/** Hundreds (מדורים) and, inside them, tens (תת-מדורים), for browsing with an empty search. */
function sections(list: Book[]): Section[] {
  const top = new Map<string, Section & { children: Section[] }>();
  const sub = new Map<string, Section>();
  for (const g of list) {
    const n = parseInt(g.code, 10);
    if (!(n >= 100 && n <= 999)) continue;
    const h = String(Math.floor(n / 100) * 100);
    const k = String(Math.floor(n / 10));
    let t = top.get(h);
    if (!t) top.set(h, (t = { key: h, label: SECTION_NAMES[h] ?? `מדור ${h}`, count: 0, children: [] }));
    t.count++;
    let s = sub.get(k);
    if (!s) {
      sub.set(k, (s = { key: k, label: SECTION_NAMES[k] ?? `${k}0-${k}9`, count: 0 }));
      t.children.push(s);
    }
    s.count++;
  }
  for (const t of top.values()) t.children.sort((a, b) => Number(a.key) - Number(b.key));
  return [...top.values()].sort((a, b) => Number(a.key) - Number(b.key));
}

const synced = syncBooks((rows, fresh) => {
  ({ groups, byId } = linkCatalog(rows));
  last = { key: "", hits: [] };
  post({ type: "ready", total: groups.length, sections: sections(groups), fresh });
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
