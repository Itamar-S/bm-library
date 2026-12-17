// Moving a range of numbers: the librarian chooses the books, the new first number and how to count,
// sees every new number, and only then moves.

import { ask, working } from "../lib/ask";
import { normalizeCode, type LibraryBook } from "../lib/books";
import { syncShelves } from "../lib/data";
import { planMove, readRange, shelfEffect, type Method, type MoveRow } from "../lib/moves";
import { placeOf } from "../lib/sections";
import { latestByShelf, toRanges, type ShelfRange } from "../lib/shelves";
import { compressNumbers, escapeHtml as e } from "../lib/text";
import type { Desk } from "./catalog";
import { saveExcel } from "./excel";
import { loadSections, sectionTree } from "./sections";
import { authorOf, booksStamp, loadBooks } from "./store";

const LISTED = 300;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const n = (x: number) => x.toLocaleString("he");
const ltr = (s: string | number) => `<bdi dir="ltr">${e(s)}</bdi>`;
const name = (b: LibraryBook) => b.title ?? "ללא שם";
const count = (x: number) => (x === 1 ? "ספר אחד" : `${n(x)} ספרים`);

let desk: Desk;
let reload: () => Promise<void>;
let busy = false;

const form = () => $<HTMLFormElement>("moveForm");
const value = (field: string) => (form().elements.namedItem(field) as HTMLInputElement | RadioNodeList).value.trim();

async function shelfRanges(): Promise<ShelfRange[] | null> {
  let ranges: ShelfRange[] | null = null;
  await syncShelves((rows) => (ranges = toRanges(latestByShelf(rows)))).catch((err: unknown) =>
    console.warn("shelves:", err),
  );
  return ranges;
}

async function preview() {
  const panel = $("movePanel");
  const stop = (text: string) => {
    panel.hidden = false;
    panel.innerHTML = `<p class="warn">${text}</p>`;
  };
  const range = readRange(value("from"), value("to") || value("from"));
  const target = normalizeCode(value("target"));
  if (!range) return stop(`הטווח לא תקין. צריך למשל מ-${ltr("380.10")} עד ${ltr("380.30")}.`);
  if (!target) return stop(`המספר החדש לא תקין. צריך למשל ${ltr("381.05")}.`);
  const [books, ranges] = await Promise.all([loadBooks(desk), shelfRanges()]);
  if (!books) return;
  // The plan holds for what was just loaded; the database refuses it if a book changed since
  const stamp = booksStamp();
  const rows = planMove(books, range, target, value("method") as Method);
  if ("problem" in rows) return stop(rows.problem);
  show(rows, ranges, { from: range.from, to: range.to.replace(/\.999$/, ".99"), target }, stamp);
}

function show(
  rows: MoveRow[],
  ranges: ShelfRange[] | null,
  note: { from: string; to: string; target: string },
  stamp: string | null,
) {
  const panel = $("movePanel");
  const taken = rows.filter((r) => r.taken.length);
  const bound = rows.reduce((sum, r) => sum + r.bound, 0);

  // Where the new numbers belong
  const places = new Map<string, number>();
  for (const r of rows) {
    const path = placeOf(sectionTree(), r.code);
    const key = path.length > 1 ? path.join(" › ") : `!${r.code.slice(0, 3)}`;
    places.set(key, (places.get(key) ?? 0) + 1);
  }
  const placeHtml = [...places]
    .map(([key, many]) =>
      key.startsWith("!")
        ? `<li class="warn">${count(many)}: ${ltr(key.slice(1))} לא שייך לשום תת-מדור. אפשר לצרף אותו בחלק "מדורים".</li>`
        : `<li>${count(many)}: ${e(key)}</li>`,
    )
    .join("");

  panel.hidden = false;
  panel.innerHTML = `
    <ul class="counts">
      <li>יעברו: <b>${n(rows.length)}</b></li>
      ${bound ? `<li>כרוכים שיעברו איתם: <b>${n(bound)}</b></li>` : ""}
      ${taken.length ? `<li class="warn">למספר תפוס: <b>${n(taken.length)}</b></li>` : ""}
    </ul>
    <p>המקום החדש:</p>
    <ul class="plain">${placeHtml}</ul>
    ${mapHtml(rows, ranges)}
    <ul class="rows moves">${rows
      .slice(0, LISTED)
      .map(
        (r) => `<li><span class="codes">${ltr(r.book.code!)} ← <b>${ltr(r.code)}</b></span>
          <span>${e(name(r.book))}${r.bound ? `<small>ועוד ${r.bound === 1 ? "חיבור אחד שכרוך" : `${r.bound} שכרוכים`} בו</small>` : ""}${
            r.taken.length ? `<small class="warn">תפוס: ${e(r.taken.map(name).join(", "))}</small>` : ""
          }</span></li>`,
      )
      .join(
        "",
      )}${rows.length > LISTED ? `<li><span></span><small>ועוד ${n(rows.length - LISTED)}. הרשימה המלאה באקסל.</small></li>` : ""}</ul>
    <div class="actions">
      <button type="button" class="btn primary" id="runMove">העברת ${count(rows.length)}</button>
      <button type="button" class="btn" id="saveMove">הרשימה לאקסל</button>
      <button type="button" class="btn" id="closeMove">ביטול</button>
    </div>`;
  panel.scrollIntoView({ block: "nearest" });
  $("closeMove").addEventListener("click", () => (panel.hidden = true));
  $("saveMove").addEventListener("click", () => {
    saveExcel("העברת מספרים", [
      {
        sheet: "העברה",
        rows: [
          ["מספר ישן", "מספר חדש", "שם הספר", "מחבר", "כרכים", "תפוס על ידי"],
          ...rows.map((r) => [
            r.book.code,
            r.code,
            r.book.title,
            authorOf(r.book) || null,
            r.book.vols,
            r.taken.map(name).join(", ") || null,
          ]),
        ],
        widths: [10, 10, 44, 26, 8, 34],
      },
    ]).catch((err: unknown) => {
      console.error(err);
      desk.toast("הפעולה נכשלה. נסו שוב.");
    });
  });
  $("runMove").addEventListener(
    "click",
    (ev) => void working(ev.currentTarget as Element, () => run(rows, note, stamp, taken.length)),
  );
}

/** Shelves are mapped by numbers, so new numbers may point at other shelves. */
function mapHtml(rows: MoveRow[], ranges: ShelfRange[] | null): string {
  if (!ranges) return "";
  const { before, after, lost } = shelfEffect(rows, ranges);
  const list = (map: Map<string, number[]>) =>
    [...map]
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .map(
        ([col, shelves]) => `<span class="shelf">${ltr(col.toUpperCase())} מדף ${ltr(compressNumbers(shelves))}</span>`,
      )
      .join(", ");
  if (!before.size && !after.size) return `<p class="muted">המפה: הספרים האלה עדיין לא ממופים.</p>`;
  return `<details class="map-effect"><summary>איפה הם יופיעו במפה</summary>
    <p>היום: ${list(before) || "לא ממופים"}.</p>
    <p>אחרי ההעברה: ${list(after) || "בלי מיקום"}.${lost ? ` <span class="warn">${count(lost)} בלי מיקום.</span>` : ""}</p>
    <p class="muted">המפה הולכת לפי המספרים שמופו בכל מדף, וההעברה לא משנה אותם. אחרי שמסדרים את הספרים, מפו מחדש את המדפים שהשתנו.</p></details>`;
}

async function run(
  rows: MoveRow[],
  note: { from: string; to: string; target: string },
  stamp: string | null,
  taken: number,
) {
  const body = `${taken ? `${count(taken)} יקבלו מספר שכבר תפוס. ` : ""}אפשר לבטל ביומן הפעולות.`;
  if (busy || !(await ask(`להעביר ${count(rows.length)} למספרים החדשים?`, { body, yes: "העברה" }))) return;
  busy = true;
  const res = await desk.call<{ moved?: number; taken?: number }>("move_books", {
    p_stamp: stamp,
    p_moves: rows.map((r) => ({ id: r.book.id, code: r.code })),
    p_note: note,
    p_taken_ok: taken > 0,
  });
  busy = false;
  if (!res) return;
  if (res.taken) return desk.toast("בינתיים אחד המספרים החדשים נתפס. הציגו את התצוגה המקדימה שוב.");
  $("movePanel").hidden = true;
  desk.toast(`הועברו ${count(res.moved!)}`);
  void Promise.all([reload(), loadSections(), desk.refresh()]);
}

export function initMove(host: Desk, reloadBooks: () => Promise<void>) {
  desk = host;
  reload = reloadBooks;
  form().addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (busy) return;
    void working(ev.submitter, () =>
      preview().catch((err: unknown) => {
        console.error(err);
        desk.toast("הפעולה נכשלה. נסו שוב.");
      }),
    );
  });
  // A plan on screen must match what is typed
  form().addEventListener("input", () => ($("movePanel").hidden = true));
}
