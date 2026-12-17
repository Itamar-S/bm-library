import { afterEach, expect, it, vi } from "vitest";
import { fetchAll, rpc } from "./rest";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps page order and rejects truncated shelf data", async () => {
  const first = Array.from({ length: 1000 }, (_, i) => i);
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.includes("offset=1000") ? [1000] : first));
  expect(await fetchAll("shelves", "*", "id.asc", 1001)).toEqual([...first, 1000]);
  await expect(fetchAll("shelves", "*", "id.asc", 1002)).rejects.toThrow("Incomplete");
});

it("sends a message also through a database that does not know p_via yet", async () => {
  const sent: string[][] = [];
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    const names = Object.keys(JSON.parse(init.body));
    sent.push(names);
    return names.includes("p_via") ? new Response("{}", { status: 404 }) : Response.json({ id: 1, count: 2 });
  });
  expect(await rpc("send_message", { p_body: "x", p_via: {} })).toEqual({ id: 1, count: 2 });
  expect(sent).toEqual([["p_body", "p_via"], ["p_body"]]);
});
