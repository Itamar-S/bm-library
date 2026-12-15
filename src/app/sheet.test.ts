import { expect, it } from "vitest";
import { sheetHeight } from "./sheet";

it.each([280, 320, 360, 375, 640, 667, 852, 915])("keeps sheet snaps ordered at %i px", (viewport) => {
  const height = viewport - 56;
  const half = sheetHeight("half", height, viewport);
  expect(sheetHeight("peek", height, viewport)).toBeLessThan(half);
  expect(half).toBeLessThan(sheetHeight("full", height, viewport));
  expect(sheetHeight("full", height, viewport)).toBe(height);
});
