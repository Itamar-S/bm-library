// Minimal PostgREST calls. Plain fetch keeps supabase-js out of the main bundle.

import { SUPABASE_KEY, SUPABASE_URL } from "../config";

const PAGE = 1000; // Supabase's default max rows per request

const headers = (extra: Record<string, string> = {}) => ({
  apikey: SUPABASE_KEY,
  Authorization: `Bearer ${SUPABASE_KEY}`,
  ...extra,
});

async function get(path: string, extra?: Record<string, string>): Promise<Response> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: headers(extra) });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
  return res;
}

/** Row count from the Content-Range header, without fetching rows. */
export async function countRows(table: string): Promise<number> {
  const res = await get(`${table}?select=*&limit=1`, {
    Prefer: "count=exact",
    "Range-Unit": "items",
    Range: "0-0",
  });
  const total = Number(res.headers.get("content-range")?.split("/")[1]);
  if (!Number.isFinite(total)) throw new Error("No row count");
  return total;
}

/** Every row, pages fetched in parallel. `order` must be a unique, stable sort. */
export async function fetchAll<T>(table: string, select: string, order: string, total?: number): Promise<T[]> {
  const n = total ?? (await countRows(table));
  const pages = Array.from({ length: Math.ceil(n / PAGE) }, (_, i) =>
    get(`${table}?select=${select}&order=${order}&offset=${i * PAGE}&limit=${PAGE}`).then(
      (r) => r.json() as Promise<T[]>,
    ),
  );
  const rows = (await Promise.all(pages)).flat();
  if (rows.length < n) throw new Error("Incomplete table response");
  return rows;
}

export async function fetchJson<T>(path: string): Promise<T> {
  return (await get(path)).json() as Promise<T>;
}

/** Calls a database function. */
export async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: headers({ "Content-Type": "application/json" }),
    body: JSON.stringify(args),
  });
  if (res.status === 404 && "p_via" in args) {
    // Until 20261218090000_message_groups.sql is applied, send_message() has no p_via
    const { p_via: _, ...known } = args;
    return rpc<T>(name, known);
  }
  if (!res.ok) throw new Error(`${name}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}
