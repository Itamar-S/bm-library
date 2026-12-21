// The catalog card on the librarian's page: import from Excel, export, and the report of rows that
// need a look.

import {
  COLUMNS,
  compareBooks,
  differences,
  findIssues,
  parseSheet,
  toSheet,
  type Cell,
  type LibraryBook,
} from "../lib/books";
import { ask } from "../lib/ask";
import { escapeHtml as e } from "../lib/text";
import { reloadBooks } from "./books";
import { readExcel, saveExcel } from "./excel";
import { loadSections } from "./sections";
import { loadBooks } from "./store";

export interface Desk {
  call<T extends object>(name: string, args?: Record<string, unknown>): Promise<T | null>;
  toast(text: string): void;
  refresh(): Promise<void>;
}

const PART = 1000; // books per request
const LISTED = 100; // rows shown per list; the Excel report has them all
const SHEET = "tblbooks";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const n = (x: number) => x.toLocaleString("he");
let desk: Desk;

/** Closes the lists, after something changed. */
export function closePanels() {
  $("reportPanel").hidden = true;
  $("importPanel").hidden = true;
}

let count: number | undefined;
let working = false;

export function showCatalogState(total: number | undefined) {
  count = total;
  $("catalogState").textContent = count
    ? `${n(count)} כותרים בקטלוג.`
    : "הקטלוג עדיין מגיע מקובץ האקסל הישן. ייבוא ראשון יעביר אותו לכאן.";
  setControls();
}

function setControls() {
  $<HTMLInputElement>("importFile").disabled = working || count === undefined;
  for (const id of ["exportBooks", "showReport"]) $<HTMLButtonElement>(id).disabled = working || !count;
  for (const b of document.querySelectorAll<HTMLButtonElement>(".panel .actions button")) b.disabled = working;
}

/** One task at a time; the button says it is working. */
async function busy(button: HTMLElement, task: () => Promise<void>) {
  working = true;
  setControls();
  button.setAttribute("aria-busy", "true");
  try {
    await task();
  } catch (err) {
    console.error(err);
    desk.toast("הפעולה נכשלה. נסו שוב.");
  } finally {
    button.removeAttribute("aria-busy");
    working = false;
    setControls();
  }
}

const saveBooks = (name: string, sheets: { sheet: string; books: LibraryBook[] }[]) =>
  saveExcel(
    name,
    sheets.map((s) => ({ sheet: s.sheet, rows: toSheet(s.books), widths: COLUMNS.map(([, , , width]) => width) })),
  );

async function readSheet(file: File): Promise<Cell[][]> {
  const sheets = await readExcel(file);
  return (sheets.find((s) => s.sheet === SHEET) ?? sheets[0])?.rows ?? [];
}

// ---- Report

const bookLine = (b: LibraryBook, extra = "") =>
  `<li><bdi dir="ltr">${e(b.code ?? "ללא")}</bdi><span>${e(b.title ?? "ללא שם")}</span>${extra ? `<small>${extra}</small>` : ""}</li>`;

/** The same, opening the book's form. */
const bookButton = (b: LibraryBook, extra = "") =>
  `<li><button type="button" data-book="${b.id}"><bdi dir="ltr">${e(b.code ?? "ללא")}</bdi><span>${e(b.title ?? "ללא שם")}${extra ? `<small>${extra}</small>` : ""}</span></button></li>`;

const more = (total: number) =>
  total > LISTED ? `<li><span></span><small>ועוד ${n(total - LISTED)}</small></li>` : "";

function showReport(list: LibraryBook[]) {
  const issues = findIssues(list);
  const panel = $("reportPanel");
  panel.hidden = false;
  panel.innerHTML = issues.length
    ? `<p class="muted">שורות שכדאי לבדוק. אף אחת מהן לא מפריעה לאתר לעבוד. לחיצה על ספר פותחת אותו לתיקון.</p>${issues
        .map(
          (i) => `<details><summary data-count="${n(i.books.length)}">${e(i.title)}</summary>
            ${i.hint ? `<p class="muted">${e(i.hint)}</p>` : ""}
            <ul class="rows found">${i.books
              .slice(0, LISTED)
              .map((b) =>
                bookButton(
                  b,
                  i.key === "section"
                    ? `בקובץ: מדור ${e(b.section ?? "ריק")}, תת-מדור ${e(b.subsection ?? "ריק")}`
                    : i.key === "no-host" && b.in_book
                      ? `בתוך: ${e(b.in_book)}`
                      : "",
                ),
              )
              .join("")}${more(i.books.length)}</ul></details>`,
        )
        .join("")}<div class="actions"><button type="button" class="btn" id="saveReport">הורדת הדוח המלא</button></div>`
    : `<p>לא נמצאו חריגים.</p>`;
  const save = document.getElementById("saveReport");
  save?.addEventListener("click", () =>
    busy(save, () =>
      saveBooks(
        "דוח חריגים",
        issues.map((i) => ({ sheet: i.title.slice(0, 31), books: i.books })),
      ),
    ),
  );
}

// ---- Import

async function previewImport(file: File) {
  const panel = $("importPanel");
  $("reportPanel").hidden = true;
  panel.hidden = false;
  panel.innerHTML = `<p class="muted">קורא את הקובץ…</p>`;
  const stop = (text: string) => (panel.innerHTML = `<p class="warn">${text}</p>`);

  let sheet: Cell[][];
  try {
    sheet = await readSheet(file);
  } catch (err) {
    console.warn(err);
    return stop("לא הצלחתי לקרוא את הקובץ. צריך קובץ אקסל בסיומת xlsx.");
  }
  const parsed = parseSheet(sheet);
  if (parsed.missing.length) return stop(`חסרות בקובץ העמודות: ${e(parsed.missing.join(", "))}.`);
  if (parsed.repeatedIds.length)
    return stop(`יש ספרים שונים עם אותו codeID: ${e(parsed.repeatedIds.slice(0, 10).join(", "))}. תקנו ונסו שוב.`);
  if (!parsed.books.length) return stop("אין בקובץ ספרים.");

  const current = await loadBooks(desk);
  if (!current) return (panel.hidden = true);
  const { added, changed, absent } = compareBooks(current, parsed.books, parsed.absent);
  const byId = new Map(current.map((b) => [b.id, b]));
  const total = added.length + changed.length;
  const sameCount = parsed.books.length - total;
  // Books that are out stay even when they are not in the file
  const out = absent.length
    ? new Set(
        ((await desk.call<{ rows: { book_id: number }[] }>("librarian_loans", { p_all: false }))?.rows ?? []).map(
          (l) => l.book_id,
        ),
      )
    : new Set<number>();
  const staying = absent.filter((b) => out.has(b.id));
  const going = absent.length - staying.length;
  const absentFields = COLUMNS.filter(([, field]) => parsed.absent.includes(field)).map(([heading]) => heading);
  panel.innerHTML = `
    <ul class="counts">
      <li>חדשים: <b>${n(added.length)}</b></li>
      <li>ישתנו: <b>${n(changed.length)}</b></li>
      <li>ללא שינוי: <b>${n(sameCount)}</b></li>
    </ul>
    ${
      absent.length
        ? `<div class="absent">
            <p class="muted">${absent.length === 1 ? "ספר אחד נמצא" : `${n(absent.length)} כותרים נמצאים`} באתר ולא בקובץ. בלי סימון הם יישארו כמו שהם.</p>
            ${
              going
                ? `<label class="check"><input type="checkbox" id="removeAbsent" />${staying.length ? `להסיר מהקטלוג ${going === 1 ? "את מי שאינו מושאל" : `את ${n(going)} שאינם מושאלים`}` : "להסיר אותם מהקטלוג"}</label>`
                : `<p class="muted">כולם מושאלים עכשיו, ולכן לא יוסרו.</p>`
            }
            <details><summary data-count="${n(absent.length)}">אילו</summary><ul class="rows">${absent
              .slice(0, LISTED)
              .map((b) => bookLine(b, out.has(b.id) ? "מושאל עכשיו, יישאר" : ""))
              .join("")}${more(absent.length)}</ul></details>
          </div>`
        : ""
    }
    ${absentFields.length ? `<p class="muted">עמודות שאין בקובץ לא ישתנו: ${e(absentFields.join(", "))}.</p>` : ""}
    ${parsed.noId.length ? `<p class="warn">${n(parsed.noId.length)} שורות בלי codeID לא ייובאו (שורות ${e(parsed.noId.slice(0, 10).join(", "))}).</p>` : ""}
    ${
      changed.length
        ? `<details><summary data-count="${n(changed.length)}">מה ישתנה</summary><ul class="rows">${changed
            .slice(0, LISTED)
            .map((b) =>
              bookLine(
                b,
                differences(byId.get(b.id)!, b)
                  .map((d) => `${e(d.label)}: ${e(d.from.slice(0, 80))} ← ${e(d.to.slice(0, 80))}`)
                  .join("<br>"),
              ),
            )
            .join("")}${more(changed.length)}</ul></details>`
        : ""
    }
    <div class="actions">
      <p id="importNothing"${total ? " hidden" : ""}>הקובץ זהה לקטלוג. אין מה לייבא.</p>
      <button type="button" class="btn primary" id="runImport"${total ? "" : " hidden"}></button>
      <button type="button" class="btn" id="closeImport">סגירה</button>
    </div>`;
  $("closeImport").addEventListener("click", () => (panel.hidden = true));
  const run = $<HTMLButtonElement>("runImport");
  const remove = document.getElementById("removeAbsent") as HTMLInputElement | null;
  const label = () => {
    const removing = !!remove?.checked;
    const parts = [
      total ? `ייבוא ${total === 1 ? "כותר אחד" : `${n(total)} כותרים`}` : "",
      removing ? `הסרת ${going === 1 ? "כותר אחד" : `${n(going)} כותרים`}` : "",
    ].filter(Boolean);
    run.textContent = parts.join(" ו");
    run.hidden = !parts.length;
    run.classList.toggle("danger", removing);
    run.classList.toggle("primary", !removing);
    $("importNothing").hidden = !!parts.length;
  };
  label();
  remove?.addEventListener("change", label);
  run.addEventListener("click", async () => {
    const removing = !!remove?.checked;
    if (
      removing &&
      !(await ask(`להסיר ${going === 1 ? "כותר אחד" : `${n(going)} כותרים`} שאינם בקובץ?`, {
        body: "הם ייעלמו מהקטלוג ומהחיפוש. ספרים מושאלים יישארו. אפשר לבטל את כל הייבוא ביומן הפעולות.",
        yes: "ייבוא והסרה",
        danger: true,
      }))
    )
      return;
    const list = [...added, ...changed];
    // The books that did not change, so they are not taken for missing
    const sending = new Set(list.map((b) => b.id));
    const keep = removing ? parsed.books.filter((b) => !sending.has(b.id)).map((b) => b.id) : null;
    void busy(run, () => runImport(list, file.name, run, keep));
  });
}

async function runImport(list: LibraryBook[], fileName: string, button: HTMLElement, keep: number[] | null) {
  const batch = crypto.randomUUID();
  for (let i = 0; i < list.length; i += PART) {
    button.textContent = `נשלחו ${n(i)} מתוך ${n(list.length)}`;
    if (!(await desk.call("import_part", { p_batch: batch, p_part: i / PART, p_rows: list.slice(i, i + PART) })))
      return;
  }
  button.textContent = "שומר…";
  const done = await desk.call<{ added: number; changed: number; removed?: number; kept?: number }>("import_books", {
    p_batch: batch,
    p_count: list.length,
    p_file: fileName,
    ...(keep ? { p_remove: true, p_keep: `{${keep.join(",")}}` } : {}),
  });
  if (!done) return;
  closePanels();
  void Promise.all([reloadBooks(), loadSections(), desk.refresh()]);
  desk.toast(
    `הייבוא הושלם. נוספו: ${n(done.added)}, עודכנו: ${n(done.changed)}${keep ? `, הוסרו: ${n(done.removed ?? 0)}` : ""}${done.kept ? `, נשארו כי הם מושאלים: ${n(done.kept)}` : ""}`,
  );
}

export function initCatalog(host: Desk) {
  desk = host;
  const input = $<HTMLInputElement>("importFile");
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    input.value = "";
    if (file) void busy(input, () => previewImport(file).then(() => undefined));
  });
  const exporter = $("exportBooks");
  exporter.addEventListener("click", () =>
    busy(exporter, async () => {
      const list = await loadBooks(desk);
      if (list) await saveBooks("קטלוג הספרייה", [{ sheet: SHEET, books: list }]);
    }),
  );
  const report = $("showReport");
  report.addEventListener("click", () =>
    busy(report, async () => {
      $("importPanel").hidden = true;
      const list = await loadBooks(desk);
      if (list) showReport(list);
    }),
  );
}
