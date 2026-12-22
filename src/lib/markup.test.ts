import { expect, test } from "vitest";
import { DEFAULT_ABOUT } from "./about";
import { markup } from "./markup";

test("headings, lists, bold and lines", () => {
  expect(markup("## א\nב **ג**\nד\n\n- ה\n- ו\n1. ז\n---")).toBe(
    "<h3>א</h3><p>ב <b>ג</b><br>ד</p><ul><li>ה</li><li>ו</li></ul><ol><li>ז</li></ol><hr>",
  );
});

test("links: to the web, to mail, and to parts of the site", () => {
  expect(markup("[א](https://a.co/?b=1&c=2)")).toContain('href="https://a.co/?b=1&amp;c=2"');
  expect(markup("[א](הספרים שלי)")).toContain('data-place="loans"');
  expect(markup("[א](מיפוי)")).toContain('href="mapping.html"');
  expect(markup("**[א](פנייה)**")).toBe(
    '<p><b><button type="button" class="link" data-place="inquiry">א</button></b></p>',
  );
});

test("a phone number dials, other numbers do not", () => {
  expect(markup("טלפון 050-1234567.")).toContain('href="tel:0501234567"');
  expect(markup("מספר 120.05, שנת 2026, 100-199")).not.toContain("<a");
});

test("nothing that was written becomes code", () => {
  for (const bad of [
    "<img src=x onerror=alert(1)>",
    "[א](javascript:alert)",
    "[א](JaVaScRiPt:x)",
    "[א](data:text/html,x)",
    '[א](https://a.co/"onclick="x)',
    "[<b>](constructor)",
    "## <script>x</script>",
  ]) {
    const html = markup(bad);
    expect(html).not.toMatch(/<(img|script)|href="(javascript|data)|"onclick="/i);
    expect(html).not.toContain("undefined");
  }
});

test("the text that comes with the site has no leftover signs", () => {
  expect(markup(DEFAULT_ABOUT)).not.toMatch(/\*\*|##|\]\(/);
});
