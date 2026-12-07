// Books and shelf ranges, cached in IndexedDB: a repeat visit starts instantly from the cache and
// then checks Supabase for changes (stale-while-revalidate). Books are one JSON file in Supabase
// Storage (written by scripts/sync_books.py); shelf ranges are rows in shelf_submissions.

import type { RawBook } from "./types";
import type { ShelfConfig, Submission } from "./shelves";
import { cacheGet, cacheSet } from "./cache";
import { SUPABASE_URL } from "../config";
import { countRows, fetchAll, fetchJson } from "./rest";

const BOOKS_URL = `${SUPABASE_URL}/storage/v1/object/public/catalog/books.json`;
const SHELF_FIELDS = "id,column_id,shelf_num,status,start_code,start_vol,end_code,end_vol,created_at";

interface Cached<T> {
  version: string;
  rows: T[];
}

/** Rows count + newest change: cheap to ask, changes whenever the table does. */
async function tableVersion(table: string, stamp: string): Promise<{ version: string; total: number }> {
  const [total, latest] = await Promise.all([
    countRows(table),
    fetchJson<Record<string, string>[]>(`${table}?select=${stamp}&order=${stamp}.desc&limit=1`),
  ]);
  return { version: `${total}|${latest[0]?.[stamp] ?? ""}`, total };
}

/**
 * Calls `onRows` with cached rows right away (when there are any), then again if Supabase has newer
 * data. Resolves once the fresh check is done.
 */
async function syncTable<T>(
  table: string,
  select: string,
  order: string,
  stamp: string,
  onRows: (rows: T[], fresh: boolean) => void,
): Promise<void> {
  const key = `table:${table}`;
  const cached = await cacheGet<Cached<T>>(key);
  if (cached) onRows(cached.rows, false);
  const { version, total } = await tableVersion(table, stamp);
  if (cached?.version === version) return;
  const rows = await fetchAll<T>(table, select, order, total);
  onRows(rows, true);
  void cacheSet(key, { version, rows } satisfies Cached<T>);
}

export async function syncBooks(onRows: (rows: RawBook[], fresh: boolean) => void): Promise<void> {
  const key = "file:books";
  const cached = await cacheGet<Cached<RawBook>>(key);
  if (cached) onRows(cached.rows, false);
  // no-cache: the browser revalidates with the ETag, so an unchanged file costs a 304.
  const res = await fetch(BOOKS_URL, { cache: "no-cache" });
  if (!res.ok) throw new Error(`books.json: ${res.status}`);
  const version = res.headers.get("etag") ?? "";
  if (cached && version && cached.version === version) return;
  const rows = (await res.json()) as RawBook[];
  onRows(rows, true);
  void cacheSet(key, { version, rows } satisfies Cached<RawBook>);
}

export function syncShelves(onRows: (rows: Submission[], fresh: boolean) => void) {
  return syncTable<Submission>("shelf_submissions", SHELF_FIELDS, "created_at.asc,id.asc", "created_at", onRows);
}

export async function loadShelfConfig(): Promise<ShelfConfig> {
  const res = await fetch(`${import.meta.env.BASE_URL}data/shelf_config.json`, {
    cache: "no-cache",
  });
  if (!res.ok) throw new Error(`shelf_config.json: ${res.status}`);
  return res.json() as Promise<ShelfConfig>;
}
