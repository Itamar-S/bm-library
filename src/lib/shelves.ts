// Where is a book? Shelf ranges come from the mapping page (Supabase table shelf_submissions),
// shelf counts per column from shelf_config.json.

import bundledConfig from "../../public/data/shelf_config.json";
import { padCode } from "./text";

/** Shelf columns in library_map.svg: a1, f10, d3_2 ... */
export const COLUMN_ID = /^[a-z]\d+(_\d+)?$/i;

export interface Submission {
  column_id: string;
  shelf_num: number;
  status: "indexed" | "empty" | "unindexed" | string;
  start_code: string | null;
  start_vol: number | null;
  end_code: string | null;
  end_vol: number | null;
  created_at: string;
}

export interface ShelfConfig {
  default: number;
  letters?: Record<string, number>;
  columns?: Record<string, number>;
}

export interface ShelfRange {
  col: string;
  shelf: number;
  start: string;
  sVol: number;
  end: string;
  eVol: number;
}

export interface ShelfHit {
  col: string;
  shelf: number;
  vols: number[];
}

export const FALLBACK_SHELF_CONFIG: ShelfConfig = bundledConfig;

/** Rows are append-only: the newest row for a column+shelf wins. Input must be oldest first. */
export function latestByShelf(rows: Submission[]): Map<string, Submission> {
  const latest = new Map<string, Submission>();
  for (const r of rows) if (r.shelf_num >= 1) latest.set(`${r.column_id}|${r.shelf_num}`, r);
  return latest;
}

export function toRanges(latest: Map<string, Submission>): ShelfRange[] {
  return [...latest.values()]
    .filter((r) => r.status === "indexed" && r.start_code && r.end_code)
    .map((r) => ({
      col: r.column_id.toLowerCase(),
      shelf: Number(r.shelf_num),
      start: padCode(r.start_code),
      sVol: r.start_vol || 0,
      end: padCode(r.end_code),
      eVol: r.end_vol || 0,
    }));
}

export function shelfCount(colId: string, cfg: ShelfConfig): number {
  const id = colId.toLowerCase();
  const base = id.replace(/_\d+$/, "");
  const cols = cfg.columns || {};
  return cols[id] ?? cols[base] ?? (cfg.letters || {})[id[0] ?? ""] ?? cfg.default ?? 5;
}

// Codes always have a 3-digit whole part, so comparing padded strings compares them as decimals.
function inRange(r: ShelfRange, q: string, v: number): boolean {
  const afterStart = q > r.start || (q === r.start && (v === 0 || v >= r.sVol));
  const beforeEnd = q < r.end || (q === r.end && (v === 0 || r.eVol === 0 || v <= r.eVol));
  return afterStart && beforeEnd;
}

/**
 * Each volume of a multi-volume set is looked up separately, so a set split across columns shows
 * all of them. Hits are ordered by the first volume they hold, then column and shelf.
 */
export function findLocations(ranges: ShelfRange[], code: string, vols: number) {
  const q = padCode(code);
  const volList = vols > 1 ? Array.from({ length: vols }, (_, i) => i + 1) : [0];
  const hits = new Map<string, ShelfHit>();
  const missingVols: number[] = [];

  for (const v of volList) {
    let found = false;
    for (const r of ranges) {
      if (!inRange(r, q, v)) continue;
      found = true;
      const key = `${r.col}|${r.shelf}`;
      let hit = hits.get(key);
      if (!hit) hits.set(key, (hit = { col: r.col, shelf: r.shelf, vols: [] }));
      if (v > 0) hit.vols.push(v);
    }
    if (!found && v > 0) missingVols.push(v);
  }

  const firstVol = (h: ShelfHit) => (h.vols.length ? Math.min(...h.vols) : Infinity);
  const sorted = [...hits.values()].sort(
    (a, b) =>
      firstVol(a) - firstVol(b) || a.col.localeCompare(b.col, undefined, { numeric: true }) || a.shelf - b.shelf,
  );
  return { hits: sorted, missingVols };
}

/** Staff can omit decimal places, but an unfinished auto-filled "310." is not a code. */
export function validShelfRange(start: string, end: string, startVol: number, endVol: number): boolean {
  const code = /^\d{3}(?:\.\d+)?$/;
  if (!code.test(start) || !code.test(end)) return false;
  return Number(start) < Number(end) || (Number(start) === Number(end) && (!endVol || startVol <= endVol));
}
