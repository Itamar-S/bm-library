// What happened to a book or to a person, for the librarian: every loan, the changes to a book, and
// the messages a person got. Folded in the forms, and asked for only when opened.

import { ask } from "../lib/ask";
import { BOOK_LABELS, type LibraryBook } from "../lib/books";
import { hebrewDate, hebrewDateTime } from "../lib/hebrew-date";
import { escapeHtml as e } from "../lib/text";
import type { Desk } from "./catalog";

interface Loan {
  id: number;
  vol: number | null;
  borrowed_at: string;
  due_at: string | null;
  returned_at: string | null;
}
export interface Change {
  id: number;
  at: string;
  action: string;
  detail: { action?: string; on?: boolean };
  undone_at: string | null;
  /** the book came in with this action */
  added: boolean;
  /** what changed, before and after */
  fields: Record<string, [unknown, unknown]>;
}
interface BookHistory {
  loans: (Loan & { person_id: number; name: string })[];
  changes: Change[];
}
interface PersonHistory {
  loans: (Loan & { book_id: number; code: string | null; title: string | null })[];
  /** null for whoever runs the site */
  messages: { body: string; sent_at: string; read_at: string | null; deleted_at?: string | null }[] | null;
}

const n = (x: number) => x.toLocaleString("he");
const date = (iso: string) => e(hebrewDate(new Date(iso)));
const SHOWN = 30;

const CHANGES: Record<string, string> = {
  import_books: "ייבוא קטלוג",
  add_book: "נוסף לקטלוג",
  edit_book: "עריכה",
  remove_book: "הוסר מהקטלוג",
  move_books: "העברת מספרים",
  save_sections: "שינוי מדורים",
  mark_english: "סימון אנגלית",
  make_referrals: "הפיכה להפניה",
};

/** Follow from other fields, or are kept only for the Excel file */
const QUIET = new Set(["section", "subsection", "in_book", "in_book_code", "alias"]);
const LONG = 80;
/** Clearer here than the headings of the Excel file */
const NAMES: Record<string, string> = { title: "שם הספר", rare: "ספר נדיר", parent_id: "כריכה" };

function value(field: string, v: unknown): string {
  if (field === "parent_id") return v ? "כרוך בספר אחר" : "ספר נפרד";
  if (typeof v === "boolean" || (field === "rare" && v === null)) return v ? "כן" : "לא";
  const text = String(v ?? "").trim();
  if (!text) return "ריק";
  const short = text.length > LONG ? `${text.slice(0, LONG)}…` : text;
  return field === "code" ? `<bdi dir="ltr">${e(short)}</bdi>` : `"${e(short)}"`;
}

/** One change of a book, with what it was before and after. Null when nothing that is shown here changed. */
export function changeHtml(c: Change): string | null {
  const undo = c.action === "undo";
  const action = undo ? (c.detail.action ?? "") : c.action;
  const fields = Object.entries(c.fields).filter(([f]) => f !== "deleted_at" && !QUIET.has(f));
  const removal = "deleted_at" in c.fields;
  if (!fields.length && !c.added && !removal && ["edit_book", "import_books", "move_books"].includes(action))
    return null;
  const name = c.added && action === "import_books" ? "נוסף בייבוא קטלוג" : (CHANGES[action] ?? action);
  const lines = fields.map(
    ([f, [from, to]]) =>
      `<small>${e(NAMES[f] ?? BOOK_LABELS.get(f as keyof LibraryBook) ?? f)}: ${value(f, from)} ← ${value(f, to)}</small>`,
  );
  return `<li${c.undone_at ? ` class="is-undone"` : ""}><div><span>${undo ? "ביטול: " : ""}${e(name)}${c.undone_at ? " (בוטל)" : ""}</span>${lines.join("")}</div><small>${e(hebrewDateTime(new Date(c.at)))}</small></li>`;
}

const when = (l: Loan) =>
  l.returned_at
    ? `${date(l.borrowed_at)} עד ${date(l.returned_at)}`
    : `מאז ${date(l.borrowed_at)}, <b>${l.due_at && Date.parse(l.due_at) < Date.now() ? `<span class="late">באיחור</span>` : "עדיין מושאל"}</b>`;

const list = (rows: string[], empty: string) =>
  rows.length
    ? `<ul class="rows history">${rows.slice(0, SHOWN).join("")}${rows.length > SHOWN ? `<li><small>ועוד ${n(rows.length - SHOWN)}</small></li>` : ""}</ul>`
    : `<p class="muted">${empty}</p>`;

/** A folded part at the end of a form; it asks the database when it is opened. */
export function historyFold(box: HTMLElement, load: () => Promise<string | null>) {
  box.innerHTML = `<details class="fold"><summary>היסטוריה</summary><div class="history-body"><p class="muted">טוען…</p></div></details>`;
  const fold = box.querySelector("details")!;
  const fill = async () => {
    const html = await load();
    if (fold.isConnected)
      fold.querySelector(".history-body")!.innerHTML = html ?? `<p class="muted">לא נטען. נסו שוב.</p>`;
  };
  fold.addEventListener("toggle", () => fold.open && void fill());
  return fill;
}

export async function bookHistory(desk: Desk, id: number): Promise<string | null> {
  const res = await desk.call<BookHistory>("book_history", { p_book: id });
  if (!res) return null;
  const loans = res.loans.map(
    (l) => `<li><span>${e(l.name)}${l.vol ? `, כרך ${l.vol}` : ""}</span><small>${when(l)}</small></li>`,
  );
  const changes = res.changes.map(changeHtml).filter((row) => row !== null);
  return `<h3>השאלות<small>${n(loans.length)}</small></h3>${list(loans, "הספר לא הושאל.")}
    <h3>שינויים<small>${n(changes.length)}</small></h3>${list(changes, "אין שינויים רשומים.")}`;
}

export async function personHistory(desk: Desk, id: number): Promise<string | null> {
  const res = await desk.call<PersonHistory>("person_history", { p_person: id });
  if (!res) return null;
  const open = res.loans.filter((l) => !l.returned_at).length;
  const loans = res.loans.map(
    (l) =>
      `<li><span>${l.code ? `<bdi dir="ltr">${e(l.code)}</bdi> ` : ""}${e(l.title ?? "ללא שם")}${l.vol ? `, כרך ${l.vol}` : ""}</span><small>${when(l)}</small></li>`,
  );
  const messages = res.messages?.map(
    (m) =>
      `<li><span class="message-body">${e(m.body)}</span><small>${e(hebrewDateTime(new Date(m.sent_at)))} · ${m.deleted_at ? (m.read_at ? "נקראה, ונמחקה אצל הנמען" : "נמחקה אצל הנמען בלי שנקראה") : m.read_at ? "נקראה" : "לא נקראה"}</small></li>`,
  );
  const back = open
    ? `<button type="button" class="btn small" data-return-person="${id}" data-count="${open}">החזרת ${open === 1 ? "הספר" : `כל ${n(open)} הספרים`}</button>`
    : "";
  return `<h3>השאלות<small>${n(loans.length)}${open ? `, ${n(open)} מושאלים עכשיו` : ""}</small></h3>${back}${list(loans, "לא שאל ספרים.")}
    ${messages ? `<h3>הודעות<small>${n(messages.length)}</small></h3>${list(messages, "לא נשלחו הודעות.")}` : ""}`;
}

/**
 * Everything one person holds, or everything that is out in the library, goes back as one action
 * that the log can undo. Asks twice when it is more than a few books.
 */
export async function returnAll(desk: Desk, count: number, person?: { id: number; name: string }): Promise<boolean> {
  const books = count === 1 ? "ספר אחד" : `${n(count)} ספרים`;
  const question = person ? `להחזיר את כל הספרים של ${person.name}?` : "להחזיר את כל הספרים המושאלים בספרייה?";
  const body = `${books} יסומנו כמוחזרים היום. אפשר לבטל ביומן הפעולות.`;
  if (!(await ask(question, { body, yes: "המשך", danger: true }))) return false;
  if (
    !(await ask(`בטוח? ${books} יוחזרו ${person ? `מ${person.name}` : "מכל מי שמחזיק ספרים"}.`, {
      yes: `החזרת ${books}`,
      danger: true,
    }))
  )
    return false;
  const res = await desk.call<{ done: number }>("return_all", { p_person: person?.id ?? null, p_count: count });
  if (!res) return false;
  desk.toast(res.done === 1 ? "ספר אחד הוחזר" : `${n(res.done)} ספרים הוחזרו`);
  return true;
}
