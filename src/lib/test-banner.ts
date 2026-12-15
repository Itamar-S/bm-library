// Marks the test site on every page, so nobody mistakes it for the real one.
import { IS_TEST } from "../config";

if (IS_TEST) {
  const el = document.createElement("div");
  el.className = "test-banner";
  el.textContent = "סביבת ניסוי";
  document.body.append(el);
}
