// The books card: finding a book, and the form that adds or changes one. The form opens from the
// search, from the report of rows to check, and from another book's form.

import { BOOK_LABELS, isAlias, normalizeCode, type LibraryBook } from "../lib/books";
import { placesOf, suggest, writeFree, type Place } from "../lib/numbers";
import { placeOf } from "../lib/sections";
import { escapeHtml as e } from "../lib/text";
import type { Desk } from "./catalog";
import { showFirst } from "./parts";
import { loadSections, sectionTree } from "./sections";
import { authorOf, booksStamp, findBooks, loadBooks } from "./store";

const SHOWN = 100;
const FIRST = 8;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const ltr = (s: string | number) => `<bdi dir="ltr">${e(s)}</bdi>`;
const name = (b: LibraryBook) => b.title ?? "ללא שם";

let desk: Desk;
let books: LibraryBook[] = [];
/** The book in the form; null for a new one. */
let editing: LibraryBook | null = null;
let before = ""; // the form as it opened, to notice unsaved changes
let autoCode = ""; // the number the form filled in by itself, which another place may replace
let saving = false;

const dialog = () => $<HTMLDialogElement>("bookDialog");
const form = () => $<HTMLFormElement>("bookForm");
const input = (field: string) => form().elements.namedItem(field) as HTMLInputElement;
const select = (field: string) => form().elements.namedItem(field) as HTMLSelectElement;

// ---- Finding

let lastQuery = "";
async function search() {
  const box = $("bookResults");
  const query = $<HTMLInputElement>("bookSearch").value;
  if (!query.trim()) {
    box.innerHTML = "";
    return showFirst(box, FIRST);
  }
  const list = await loadOnce();
  if (!list || query !== $<HTMLInputElement>("bookSearch").value) return;
  const found = findBooks(list, query);
  box.innerHTML = found.length
    ? found
        .slice(0, SHOWN)
        .map(
          (b) =>
            `<li><button type="button" data-book="${b.id}">${ltr(b.code ?? "—")}<span>${e(name(b))}<small>${e(
              [authorOf(b), b.parent_id ? "כרוך בספר אחר" : ""].filter(Boolean).join(" · "),
            )}</small></span></button></li>`,
        )
        .join("") +
      (found.length > SHOWN
        ? `<li class="muted">ועוד ${(found.length - SHOWN).toLocaleString("he")}. הוסיפו מילה כדי לצמצם.</li>`
        : "")
    : `<li class="muted">לא נמצא ספר כזה.</li>`;
  if (query !== lastQuery) delete box.dataset.shown;
  lastQuery = query;
  showFirst(box, FIRST);
}

// While typing, one check per opening is enough; the form itself always asks for the latest
let loading: Promise<LibraryBook[] | null> | null = null;
async function loadOnce() {
  if (books.length) return books;
  loading ??= load();
  const list = await loading;
  loading = null;
  return list;
}

async function load() {
  const list = await loadBooks(desk);
  if (list) books = list;
  return list;
}

/** After something else changed the catalog. */
export async function reloadBooks() {
  if (!books.length) return;
  await load();
  await search();
}

// ---- The form

/** Opens the form for a book, or for a new one (inside `host`, when given). */
export async function openBook(id: number | null, host?: number) {
  if (!(await load())) return;
  editing = id === null ? null : (books.find((b) => b.id === id) ?? null);
  if (id !== null && !editing) return desk.toast("הספר הזה כבר לא קיים.");
  form().reset();
  autoCode = "";
  const b = editing;
  const inside = host ?? b?.parent_id ?? null;
  const code = host ? (books.find((x) => x.id === host)?.code ?? "") : (b?.code ?? "");
  $("bookHeading").textContent = b ? "עריכת ספר" : "ספר חדש";
  for (const field of TEXT) input(field).value = b?.[field] ?? "";
  input("code").value = code;
  input("vols").value = b ? String(b.vols || "") : "1";
  input("copies").value = b ? String(b.copies ?? "") : "1";
  input("rare").checked = !!b?.rare;
  // 0 volumes without a volume it belongs to: one of the rows in the report
  input("bound").checked = inside !== null || b?.vols === 0;
  $("bookError").textContent = "";
  $("removeBook").hidden = !b;

  const tree = sectionTree();
  select("section").innerHTML = `<option value="">בחירת מדור</option>${tree
    .map((s) => `<option value="${s.n}">${s.n} · ${e(s.name)}</option>`)
    .join("")}`;
  select("section").value = code.slice(0, 1);
  showPlaces(code);
  showHosts(inside);
  showCode();
  showBoundWorks();
  before = snapshot();
  if (!dialog().open) dialog().showModal();
  dialog().scrollTop = 0;
  if (!b && !host) select("section").focus();
  else input("title").focus();
}

const TEXT = [
  "title",
  "honorific",
  "first_name",
  "family",
  "nickname",
  "contributors",
  "publisher",
  "city",
  "year",
  "notes",
] as const;

const snapshot = () => JSON.stringify([...new FormData(form())].filter(([k]) => k !== "section" && k !== "place"));

/** Books that stand on the shelf at a number, other than the one in the form. */
const standingAt = (code: string | null) =>
  code ? books.filter((b) => b.code === code && !b.parent_id && b.id !== editing?.id) : [];

const places = (): Place[] => placesOf(sectionTree(), Number(select("section").value));
const pickedPlace = () => places().find((p) => p.start === select("place").value);

/** The sub-sections of the chosen section, with the one that holds `code` selected. */
function showPlaces(code: string) {
  const list = places();
  select("place").innerHTML = `<option value="">בחירת תת-מדור</option>${list
    .map((p) => `<option value="${p.start}">${p.range} · ${e(p.name)}</option>`)
    .join("")}`;
  select("place").disabled = !list.length;
  // Compared by text: "120.115" lies between "120.00" and "120.99"
  select("place").value = list.find((p) => p.start <= code && code.slice(0, 6) <= p.end)?.start ?? "";
  showFree();
}

/** What is free in the chosen place, with a button that takes the first. Returns it, unless it is elsewhere. */
function showFree(): string | undefined {
  const at = pickedPlace();
  const box = $("freeNumbers");
  box.hidden = !at || input("bound").checked;
  if (box.hidden) return;
  const used = new Set(books.filter((b) => b.id !== editing?.id).map((b) => b.code));
  const { free, next } = suggest(sectionTree(), at!, (c) => used.has(c));
  const code = free[0] ?? next?.code;
  const use = code ? `<button type="button" class="btn small" data-use="${code}">שימוש ב-${ltr(code)}</button>` : "";
  if (free.length)
    box.innerHTML = `<p>המספר הפנוי הראשון: <b>${ltr(free[0]!)}</b></p>${use}<small>כל הפנויים: ${ltr(writeFree(free))}</small>`;
  else if (next?.place)
    box.innerHTML = `<p class="warn">אין כאן מספר פנוי. ההמשך של "${e(at!.name)}" הוא ב-${ltr(next.place.range)}, והפנוי הראשון שם: <b>${ltr(next.code)}</b></p>${use}`;
  else if (next)
    box.innerHTML = `<p class="warn">אין כאן מספר פנוי. אפשר להמשיך ל-<b>${ltr(next.code)}</b>. שימו לב: ${ltr(next.code.slice(0, 3))} עדיין לא שייך לשום תת-מדור. אחרי השמירה צרפו אותו בחלק "מדורים".</p>${use}`;
  else
    box.innerHTML = `<p class="warn">אין כאן מספר פנוי, וגם אין מספר המשך לפני תת-המדור הבא. אפשר להקליד מספר אחר.</p>`;
  return free[0];
}

/** Where the typed number belongs, and who already has it. */
function showCode() {
  const raw = input("code").value.trim();
  const code = normalizeCode(raw);
  const bound = input("bound").checked;
  const lines: string[] = [];
  if (!raw)
    lines.push(
      bound
        ? "הקלידו את מספר הספר שהוא כרוך בו."
        : `<span class="warn">בלי מספר קטלוגי הספר לא יופיע בחיפוש באתר.</span>`,
    );
  else if (!code) lines.push(`<span class="warn">זה לא מספר קטלוגי. צריך למשל ${ltr("120.05")}.</span>`);
  else {
    const path = placeOf(sectionTree(), code);
    lines.push(
      path.length > 1
        ? e(path.join(" › "))
        : `<span class="warn">${ltr(code.slice(0, 3))} לא שייך לשום תת-מדור.</span>`,
    );
    if (!bound) {
      const there = standingAt(code);
      lines.push(
        there.length
          ? `<b class="warn">המספר תפוס: ${e(there.slice(0, 3).map(name).join(", "))}${there.length > 3 ? ` ועוד ${there.length - 3}` : ""}</b>`
          : "<b>המספר פנוי</b>",
      );
    }
  }
  $("codeNote").innerHTML = lines.join("<br>");
}

/** For a bound work: the books at this number that it may be bound in. */
function showHosts(selected: number | null = Number(select("host").value) || null) {
  const bound = input("bound").checked;
  $("hostField").hidden = !bound;
  $("volsField").hidden = bound;
  $("codeLabel").textContent = bound ? "המספר הקטלוגי של הספר שהוא כרוך בו" : "מספר קטלוגי";
  if (!bound) return showFree();
  const list = standingAt(normalizeCode(input("code").value));
  select("host").innerHTML =
    list
      .map((b) => `<option value="${b.id}">${e([name(b), authorOf(b)].filter(Boolean).join(" · "))}</option>`)
      .join("") + `<option value="">${list.length ? "לא ידוע" : "אין ספר במספר הזה"}</option>`;
  // A book with volumes is the natural choice; one that has none may itself be waiting for its volume
  const only = list.filter((b) => b.vols);
  const choice = list.find((b) => b.id === selected) ?? (only.length === 1 ? only[0] : undefined);
  select("host").value = choice ? String(choice.id) : "";
  showFree();
}

function showBoundWorks() {
  const works = editing ? books.filter((b) => b.parent_id === editing!.id) : [];
  const box = $("boundWorks");
  box.hidden = !editing || !!editing.parent_id || !editing.code;
  box.innerHTML = `<b>כרוכים בספר הזה${works.length ? ` (${works.length})` : ""}</b>
    <ul class="found">${works.map((b) => `<li><button type="button" data-book="${b.id}"><span>${e(name(b))}<small>${e(authorOf(b))}</small></span></button></li>`).join("")}</ul>
    <button type="button" class="btn small" id="addBound">הוספת חיבור שכרוך בו</button>`;
}

const leave = () => !saving && (snapshot() === before || confirm("לצאת בלי לשמור את השינויים?"));

function useCode(code: string) {
  input("code").value = autoCode = code;
  const at = pickedPlace();
  if (code && !(at && at.start <= code && code <= at.end)) showPlaces(code); // it goes on elsewhere
  showCode();
}

/** A new book, or one without a number, gets the first free number of the place that was chosen. */
function placeChanged() {
  const code = showFree();
  const now = input("code").value.trim();
  if (!input("bound").checked && (!now || now === autoCode)) useCode(code ?? "");
}

function readForm(): { book: Partial<LibraryBook> } | { problem: string; field: string } {
  const book: Partial<LibraryBook> = {};
  for (const field of TEXT) {
    // One line each, as the Excel import reads them
    book[field] = input(field).value.replace(/\s+/g, " ").trim() || null;
  }
  if (!book.title) return { problem: "חסר שם הספר.", field: "title" };
  const raw = input("code").value.trim();
  const code = normalizeCode(raw);
  if (raw && !code) return { problem: "המספר הקטלוגי לא תקין.", field: "code" };
  book.code = code;
  for (const [field, label] of [
    ["vols", "כרכים"],
    ["copies", "עותקים"],
  ] as const) {
    const value = input(field).value.trim();
    if (value && !(/^\d{1,4}$/.test(value) && Number(value) > 0) && !(field === "copies" && value === "0"))
      return { problem: `${label}: צריך מספר.`, field };
    book[field] = value ? Number(value) : null;
  }
  // Unmarked and "not rare" mean the same here: an empty cell stays empty
  if (input("rare").checked !== !!editing?.rare) book.rare = input("rare").checked;
  const bound = input("bound").checked;
  book.parent_id = (bound && Number(select("host").value)) || null;
  if (bound) book.vols = 0;
  book.alias = !!book.parent_id && isAlias(book.title);
  return { book };
}

async function save(takenOk = false) {
  const read = readForm();
  const error = $("bookError");
  error.textContent = "";
  if ("problem" in read) {
    error.textContent = read.problem;
    return input(read.field).focus();
  }
  if (saving) return;
  saving = true;
  $<HTMLButtonElement>("saveBook").disabled = true;
  const res = await desk.call<{ id?: number; taken?: boolean; unchanged?: boolean }>("save_book", {
    p_id: editing?.id ?? null,
    p_stamp: booksStamp(),
    p_book: read.book,
    p_taken_ok: takenOk,
  });
  saving = false;
  $<HTMLButtonElement>("saveBook").disabled = false;
  if (!res) return;
  if (res.taken) {
    const there = standingAt(read.book.code ?? null);
    const who = there.length ? ` אצל "${there.slice(0, 3).map(name).join('", "')}"` : "";
    if (confirm(`המספר ${read.book.code} כבר תפוס${who}. לשמור בכל זאת את שני הספרים באותו מספר?`)) await save(true);
    return;
  }
  dialog().close();
  desk.toast(
    res.unchanged
      ? "לא היה שינוי"
      : editing
        ? "השינויים נשמרו"
        : `הספר נוסף${read.book.code ? ` במספר ${read.book.code}` : ""}`,
  );
  if (!res.unchanged) await changed();
}

async function changed() {
  await reloadBooks();
  void loadSections();
  await desk.refresh();
}

async function remove() {
  const b = editing!;
  const works = books.filter((x) => x.parent_id === b.id).length;
  const also = works ? ` יחד איתו ${works === 1 ? "יוסר החיבור שכרוך" : `יוסרו ${works} החיבורים שכרוכים`} בו.` : "";
  if (saving || !confirm(`להסיר את "${name(b)}" מהקטלוג?${also} אפשר לבטל את ההסרה ביומן הפעולות.`)) return;
  saving = true;
  const args = { p_id: b.id, p_stamp: booksStamp() };
  let res = await desk.call<{ loans?: number }>("remove_book", args);
  if (res?.loans)
    res = confirm("הספר הזה עדיין מושאל. להסיר אותו בכל זאת? ההשאלה תישאר פתוחה ברשימת ההשאלות.")
      ? await desk.call("remove_book", { ...args, p_loans_ok: true })
      : null;
  saving = false;
  if (!res) return;
  dialog().close();
  desk.toast("הספר הוסר");
  await changed();
}

/** "שם, עיר": for the action log. */
export const fieldNames = (fields: string[]) =>
  fields
    .filter((f) => !["section", "subsection", "in_book", "in_book_code", "alias"].includes(f))
    .map((f) => BOOK_LABELS.get(f as keyof LibraryBook) ?? f)
    .join(", ");

export function initBooks(host: Desk) {
  desk = host;
  let timer = 0;
  $("bookSearch").addEventListener("input", () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => void search(), 150);
  });
  $("findBook").addEventListener("submit", (ev) => {
    ev.preventDefault();
    void search();
  });
  $("newBook").addEventListener("click", () => void openBook(null));
  // Any [data-book] button on the page opens that book: results, report rows, bound works
  document.addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest<HTMLButtonElement>("button[data-book]");
    if (button && (!dialog().open || leave())) void openBook(Number(button.dataset.book));
  });

  const f = form();
  f.addEventListener("input", () => ($("bookError").textContent = ""));
  f.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void save();
  });
  select("section").addEventListener("change", () => {
    showPlaces("");
    select("place").focus();
  });
  select("place").addEventListener("change", placeChanged);
  input("code").addEventListener("input", () => {
    showCode();
    if (input("bound").checked) showHosts();
  });
  // 120.5 is 120.50 in the Excel file too: written out, so a slip for 120.05 is seen
  input("code").addEventListener("change", () => {
    const code = normalizeCode(input("code").value);
    if (!code) return;
    input("code").value = code;
    select("section").value = code[0]!;
    showPlaces(code);
    showCode();
  });
  input("bound").addEventListener("change", () => {
    if (!input("bound").checked && !input("vols").value) input("vols").value = "1";
    showHosts();
    showCode();
  });
  f.addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest("button");
    if (button?.dataset.use) useCode(button.dataset.use);
    else if (button?.id === "addBound" && leave()) void openBook(null, editing!.id);
    else if (button?.id === "removeBook") void remove();
    else if (button?.id === "closeBook" && leave()) dialog().close();
  });
  dialog().addEventListener("cancel", (ev) => {
    if (!leave()) ev.preventDefault();
  });
}
