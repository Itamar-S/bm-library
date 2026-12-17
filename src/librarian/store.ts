// Every book with every field, as the librarian works with it. Loaded once; after that each call asks
// only for what changed, so two librarians see each other's work.

import { bookText, type LibraryBook } from "../lib/books";
import { normalizeText, padCode } from "../lib/text";
import type { Desk } from "./catalog";

let books: LibraryBook[] = [];
let stamp: string | null = null;

/** One request at a time: a second one asks only for what changed since the first, not for everything again. */
let last: Promise<unknown> = Promise.resolve();
export function loadBooks(desk: Desk): Promise<LibraryBook[] | null> {
  const next = last.then(() => askBooks(desk));
  last = next.catch(() => null);
  return next;
}

/** Null when it failed: the reason was already shown. */
async function askBooks(desk: Desk): Promise<LibraryBook[] | null> {
  const change = await desk.call<{ stamp: string | null; gone: number[]; rows: LibraryBook[] }>("librarian_books", {
    p_since: stamp,
  });
  if (!change) return null;
  if (stamp === null) books = change.rows;
  else if (change.rows.length || change.gone.length) {
    const byId = new Map(books.map((b) => [b.id, b]));
    for (const id of change.gone) byId.delete(id);
    for (const b of change.rows) byId.set(b.id, b);
    books = [...byId.values()].sort((a, b) => a.id - b.id);
  }
  stamp = change.stamp;
  return books;
}

/** What the librarian is looking at; the database refuses to overwrite anything newer. */
export const booksStamp = () => stamp;

export const authorOf = (b: LibraryBook) =>
  [b.honorific, b.first_name, b.family].filter(Boolean).join(" ") || b.nickname || "";

const texts = new WeakMap<LibraryBook, string>();
/** Only the initial request returns the entire catalog. Later ones fetch changes. */
export function firstBooks<T>(args: Record<string, unknown>): Promise<T> {
  const worker = new Worker(new URL("./books.worker.ts", import.meta.url), { type: "module" });
  return new Promise<T>((resolve, reject) => {
    const rows: LibraryBook[] = [];
    worker.onerror = reject;
    worker.onmessage = ({ data }) => {
      if (!data) reject(new Error("Catalog request failed"));
      else if (data.batch) {
        const batch: LibraryBook[] = data.batch;
        batch.forEach((b, i) => texts.set(b, data.index[i]));
        rows.push(...batch);
      } else resolve({ ...data, rows });
    };
    worker.postMessage(args);
  }).finally(() => worker.terminate());
}

function textOf(b: LibraryBook): string {
  let text = texts.get(b);
  if (text === undefined) {
    text = bookText(b);
    texts.set(b, text);
  }
  return text;
}

/** By number ("120", "120.5") or by words from the title and the author, in any order. */
export function findBooks(list: LibraryBook[], query: string): LibraryBook[] {
  const q = query.trim();
  if (/^\d{3}(\.\d*)?$/.test(q)) {
    const exact = padCode(q);
    return list
      .filter((b) => b.code && (b.code.startsWith(q) || b.code === exact))
      .sort((a, b) => a.code!.localeCompare(b.code!) || Number(!!a.parent_id) - Number(!!b.parent_id) || a.id - b.id);
  }
  const words = normalizeText(q).split(" ").filter(Boolean);
  if (!words.length) return [];
  const first = (b: LibraryBook) => (normalizeText(b.title).startsWith(words.join(" ")) ? 0 : 1);
  return list
    .filter((b) => words.every((w) => textOf(b).includes(w)))
    .map((b) => [first(b), b] as const)
    .sort(([x, a], [y, b]) => x - y || (a.code ?? "~").localeCompare(b.code ?? "~") || a.id - b.id)
    .map(([, b]) => b);
}
