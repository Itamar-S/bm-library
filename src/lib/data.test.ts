import { afterEach, describe, expect, test, vi } from "vitest";
import type { RawBook } from "./types";

const store = new Map<string, unknown>();
vi.mock("./cache", () => ({
  cacheGet: async (k: string) => store.get(k),
  cacheSet: async (k: string, v: unknown) => void store.set(k, v),
}));
const { syncBooks } = await import("./data");

const book = (id: number, title = `ספר ${id}`): RawBook => ({ id: String(id), code: "100.01", title });
const answer = (stamp: string | null, total: number, rows: RawBook[], gone: string[] = []) => ({
  stamp,
  total,
  rows,
  gone,
});

/** Stands in for Supabase: catalog() answers in order, then books.json. Returns what was asked. */
function server(answers: (object | number)[], file: RawBook[] = []) {
  const asked: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("books.json")) {
      asked.push("file");
      return Response.json(file, { headers: { etag: "v1" } });
    }
    asked.push(JSON.parse(String(init?.body)).p_since);
    const a = answers.shift();
    return typeof a === "number" ? new Response("no", { status: a }) : Response.json(a);
  });
  return asked;
}
async function sync() {
  const seen: [string[], boolean][] = [];
  await syncBooks((rows, fresh) => seen.push([rows.map((b) => b.title!), fresh]));
  return seen;
}

afterEach(() => {
  vi.unstubAllGlobals();
  store.clear();
});

describe("loading the catalog", () => {
  test("everything first, then only what changed", async () => {
    let asked = server([answer("t1", 2, [book(1), book(2)])]);
    expect(await sync()).toEqual([[["ספר 1", "ספר 2"], true]]);
    expect(asked).toEqual([null]);

    asked = server([answer("t1", 2, [])]);
    expect(await sync()).toEqual([[["ספר 1", "ספר 2"], false]]);
    expect(asked).toEqual(["t1"]);

    server([answer("t2", 2, [book(10), book(2, "חדש")], ["1"])]);
    expect((await sync())[1]).toEqual([["חדש", "ספר 10"], true]);
  });

  test("a cache that does not add up is replaced", async () => {
    store.set("db:books:2", { version: "t1", rows: [book(1)] });
    const asked = server([answer("t2", 3, [book(2)]), answer("t2", 3, [book(1), book(2), book(3)])]);
    expect((await sync())[1]![0]).toHaveLength(3);
    expect(asked).toEqual(["t1", null]);
  });

  test("before the move, books come from the old file", async () => {
    for (const first of [404, answer(null, 0, [])]) {
      store.clear();
      expect(server([first], [book(1)])).toBeDefined();
      expect(await sync()).toEqual([[["ספר 1"], true]]);
    }
    server([404], [book(1)]);
    expect(await sync()).toEqual([[["ספר 1"], false]]);
  });

  test("an undone move goes back to the old file", async () => {
    store.set("db:books:2", { version: "t1", rows: [book(5)] });
    store.set("file:books", { version: "v1", rows: [book(1)] });
    server([answer("t2", 0, [], ["5"])], [book(1)]);
    expect((await sync()).at(-1)).toEqual([["ספר 1"], true]);
  });

  test("a server failure keeps the cached books and reports", async () => {
    store.set("db:books:2", { version: "t1", rows: [book(1)] });
    server([500]);
    const seen: string[] = [];
    await expect(syncBooks((rows) => seen.push(rows[0]!.title!))).rejects.toThrow("500");
    expect(seen).toEqual(["ספר 1"]);
  });
});
