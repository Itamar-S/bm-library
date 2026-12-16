import { afterEach, expect, test, vi } from "vitest";

vi.mock("./rest", () => ({ rpc: async (_: string, a: { p_token: string | null }) => answers(a.p_token) }));
let answers: (token: string | null) => object;
const { hasAccess, keepToken } = await import("./access");

afterEach(() => keepToken("library", null));

test("a locked library asks whoever has no code, an open one asks nobody", async () => {
  answers = () => ({ role: null, open: false });
  expect(await hasAccess()).toBe(false);
  answers = () => ({ role: null, open: true });
  expect(await hasAccess()).toBe(true);
});

test("a device that entered the code stays in, until the code is changed", async () => {
  keepToken("library", "t");
  answers = (token) => ({ role: token === "t" ? "library" : null, open: false });
  expect(await hasAccess()).toBe(true);
  answers = () => ({ role: null, open: false });
  expect(await hasAccess()).toBe(false);
});
