// Books and shelf ranges, cached in IndexedDB: a repeat visit starts instantly from the cache and
// then checks Supabase for changes (stale-while-revalidate). A returning visitor gets only the books
// that changed. Until the librarian imports the catalog into the database, books come from the
// older books.json in Supabase Storage (written by scripts/sync_books.py).

import type { RawBook } from "./types";
import type { ShelfConfig, Submission } from "./shelves";
import type { SectionTree } from "./sections";
import type { Referral } from "./referrals";
import { cacheGet, cacheSet } from "./cache";
import { BOOKS_URL } from "../config";
import { countRows, fetchAll, fetchJson, rpc } from "./rest";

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

/** What the database function catalog() answers. */
export interface CatalogChange {
  /** null while the database holds no books */
  stamp: string | null;
  total: number;
  gone: string[];
  rows: RawBook[];
}

/** The cached catalog with the changes applied, in id order. */
export function applyChange(rows: RawBook[], change: CatalogChange): RawBook[] {
  const byId = new Map(rows.map((b) => [b.id, b]));
  for (const id of change.gone) byId.delete(id);
  for (const b of change.rows) byId.set(b.id, b);
  return [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id));
}

const askCatalog = (since: string | null) =>
  rpc<CatalogChange>("catalog", { p_since: since }).catch((err: unknown) => {
    // The database was not upgraded yet
    if (err instanceof Error && err.message.startsWith("catalog: 404")) return null;
    throw err;
  });

type OnBooks = (rows: RawBook[], fresh: boolean) => void;

export async function syncBooks(onRows: OnBooks): Promise<void> {
  const key = "db:books:2"; // the number grows when books get new fields, so old caches are not reused
  const cached = await cacheGet<Cached<RawBook>>(key);
  const file = cached ? undefined : await cacheGet<Cached<RawBook>>(FILE_KEY);
  const shown = cached ?? file;
  if (shown) onRows(shown.rows, false);

  let change = await askCatalog(cached?.version ?? null);
  if (!change?.total) return syncFile(onRows, file);
  let rows = applyChange(cached?.rows ?? [], change);
  if (rows.length !== change.total) {
    // The cache does not add up: start over
    change = await askCatalog(null);
    if (!change) throw new Error("catalog: no answer");
    rows = change.rows;
  } else if (cached && change.stamp === cached.version) return;
  onRows(rows, true);
  void cacheSet(key, { version: change.stamp ?? "", rows } satisfies Cached<RawBook>);
}

const FILE_KEY = "file:books";

/** The catalog from before it moved into the database. `cached` is what is already on screen. */
async function syncFile(onRows: OnBooks, cached: Cached<RawBook> | undefined): Promise<void> {
  // no-cache: the browser revalidates with the ETag, so an unchanged file costs a 304.
  const res = await fetch(BOOKS_URL, { cache: "no-cache" });
  if (!res.ok) throw new Error(`books.json: ${res.status}`);
  const version = res.headers.get("etag") ?? "";
  if (cached && version && cached.version === version) return;
  const rows = (await res.json()) as RawBook[];
  onRows(rows, true);
  void cacheSet(FILE_KEY, { version, rows } satisfies Cached<RawBook>);
}

export function syncShelves(onRows: (rows: Submission[], fresh: boolean) => void) {
  return syncTable<Submission>("shelf_submissions", SHELF_FIELDS, "created_at.asc,id.asc", "created_at", onRows);
}

export interface SectionVersion {
  version: number;
  tree: SectionTree;
}

/** The librarian's section tree: from the cache right away, then again if it changed. */
export async function syncSections(onTree: (now: SectionVersion) => void): Promise<void> {
  const cached = await cacheGet<SectionVersion>("sections");
  if (cached) onTree(cached);
  const now = await rpc<{ version: number; tree: SectionTree | null } | null>("sections", {
    p_known: cached?.version ?? null,
  });
  if (!now?.tree) return;
  const fresh = { version: now.version, tree: now.tree };
  onTree(fresh);
  void cacheSet("sections", fresh);
}

/** The referrals, from the cache right away, then again if they changed. */
export async function syncReferrals(onRows: (rows: Referral[]) => void): Promise<void> {
  const cached = await cacheGet<{ stamp: string; rows: Referral[] }>("referrals");
  if (cached) onRows(cached.rows);
  const now = await rpc<{ stamp: string; rows: Referral[] } | null>("referrals", { p_known: cached?.stamp ?? null });
  if (!now?.rows) return;
  onRows(now.rows);
  void cacheSet("referrals", now);
}

/** What the librarian saved, or else the file that came with the site. */
export async function loadShelfConfig(): Promise<ShelfConfig> {
  const saved = await rpc<ShelfConfig | null>("shelf_config", {}).catch(() => null);
  if (saved && typeof saved.default === "number") return saved;
  const res = await fetch(`${import.meta.env.BASE_URL}data/shelf_config.json`, {
    cache: "no-cache",
  });
  if (!res.ok) throw new Error(`shelf_config.json: ${res.status}`);
  return res.json() as Promise<ShelfConfig>;
}
