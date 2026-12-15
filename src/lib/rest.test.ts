import { afterEach, expect, it, vi } from "vitest";
import { fetchAll } from "./rest";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps page order and rejects truncated shelf data", async () => {
  const first = Array.from({ length: 1000 }, (_, i) => i);
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.includes("offset=1000") ? [1000] : first));
  expect(await fetchAll("shelves", "*", "id.asc", 1001)).toEqual([...first, 1000]);
  await expect(fetchAll("shelves", "*", "id.asc", 1002)).rejects.toThrow("Incomplete");
});
