import { expect, test } from "vitest";
import { escapeHtml, plainText } from "../lib/text";
import { changeHtml, type Change } from "./history";

const edit: Change = {
  id: 1,
  at: "2026-12-22T10:00:00Z",
  action: "edit_book",
  detail: {},
  undone_at: null,
  added: false,
  fields: {},
};

test("an edit says what changed, before and after", () => {
  const html = changeHtml({
    ...edit,
    fields: { title: ["אבג", 'א"ב <b>'], city: [null, "ירושלים"], section: [1, 2] },
  })!;
  expect(html).toContain('שם הספר: "אבג" ← "א&quot;ב &lt;b&gt;"');
  expect(html).toContain('ריק ← "ירושלים"');
  expect(html).not.toContain("section");
  expect(changeHtml({ ...edit, fields: { rare: [null, true] } })).toContain("לא ← כן");
});

test("an edit with nothing to show is left out, and other actions are not", () => {
  expect(changeHtml(edit)).toBeNull();
  expect(changeHtml({ ...edit, fields: { section: [1, 2], in_book: [null, "x"] } })).toBeNull();
  expect(changeHtml({ ...edit, action: "import_books", added: true })).toContain("נוסף בייבוא קטלוג");
  expect(changeHtml({ ...edit, action: "remove_book", fields: { deleted_at: [null, "2026"] } })).toContain(
    "הוסר מהקטלוג",
  );
  expect(
    changeHtml({ ...edit, action: "undo", detail: { action: "edit_book" }, fields: { title: ["ב", "א"] } }),
  ).toContain("ביטול: עריכה");
});

test("text for a question has no codes in it", () => {
  const said = `הודעה אל עידו קריצ'בסקי: "בתשובה: "אבג" & <x>"`;
  expect(plainText(`<b>${escapeHtml(said)}</b>`)).toBe(said);
  expect(plainText("&amp;quot;")).toBe("&quot;"); // once, not twice
});
