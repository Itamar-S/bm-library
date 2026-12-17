// Borrowing from a book's page: who has it, "I'm taking it", and "it came back". Everything is on
// trust; the server only checks that this device entered the library code.

import { errorText, keepToken, token } from "../lib/access";
import { hebrewDate } from "../lib/hebrew-date";
import { isLate, parseVols } from "../lib/loans";
import { rpc } from "../lib/rest";
import { escapeHtml as e } from "../lib/text";
import type { BookDetail } from "../lib/types";
import { askWho, currentVisitor, forgetVisitor, openMyLoans } from "./sign-in";

interface Out {
  vol: number | null;
  /** the rest only for a device that entered the code */
  id?: number;
  person?: number;
  name?: string;
  since?: string;
  due?: string | null;
}
interface BookLoans {
  error?: string;
  book: number;
  vols: number | null;
  copies: number;
  days: number | null;
  out: Out[];
}
interface Borrowed {
  error?: string;
  busy?: { id: number; vol: number | null; name: string; since: string }[];
  due?: string | null;
  max?: number | null;
  count?: number;
}

const SHOWN = 6;
const ltr = (s: string | number) => `<bdi dir="ltr">${e(s)}</bdi>`;
const date = (iso: string) => hebrewDate(new Date(iso));

let root: HTMLElement;
let current: () => BookDetail | null;
let toast: (text: string) => void;
let now: BookLoans | null = null;
let note = "";
let all = false;
let busy = false;

/** The volume on the shelf: the host of a bound work. */
const shelfId = (b: BookDetail) => Number(b.host?.id ?? b.id);

export async function showLoanSection(book: BookDetail, keepNote = false) {
  if (!keepNote) {
    note = "";
    all = false;
  }
  const res = await rpc<BookLoans>("book_loans", { p_token: token(), p_book: shelfId(book) }).catch(() => null);
  if (current() !== book && current()?.id !== book.id) return;
  now = res && !res.error ? res : null;
  render();
}

function render() {
  const box = root.querySelector<HTMLElement>("#loan");
  const book = current();
  if (!box || !book) return;
  box.hidden = !now;
  if (!now) return;
  const typed = box.querySelector("input")?.value ?? "";
  const { out, copies } = now;
  const many = (now.vols ?? 1) > 1;
  const me = currentVisitor();

  const row = (o: Out) => {
    const mine = !!me && o.person === me.id;
    const who = mine ? "אצלך" : o.name ? `אצל ${e(o.name)}` : "מושאל";
    const dates = [
      o.since ? `מאז ${e(date(o.since))}` : "",
      o.due ? `<span${isLate(o.due) ? ` class="late"` : ""}>להחזיר עד ${e(date(o.due))}</span>` : "",
    ].filter(Boolean);
    return `<li><span>${o.vol ? `<b>כרך ${ltr(o.vol)}</b> ` : ""}${who}${dates.length ? `<small>${dates.join(" · ")}</small>` : ""}</span>
      ${o.id ? `<button type="button" class="loan-back" data-back="${o.id}">החזרה</button>` : ""}</li>`;
  };
  const named = out.some((o) => o.id);
  const list = !out.length
    ? ""
    : named
      ? `<ul class="loan-list">${out
          .slice(0, all ? undefined : SHOWN)
          .map(row)
          .join(
            "",
          )}</ul>${out.length > SHOWN && !all ? `<button type="button" class="link" data-all-loans>הצגת כל ${out.length} המושאלים</button>` : ""}`
      : many
        ? `<p>כרכים מושאלים: ${ltr([...new Set(out.map((o) => o.vol))].join(", "))}</p>`
        : "";
  const state = !out.length
    ? many
      ? "כל הכרכים פנויים."
      : "הספר פנוי."
    : many
      ? "שאר הכרכים פנויים."
      : out.length < copies
        ? `${out.length === 1 ? "עותק אחד מושאל" : `${out.length} עותקים מושאלים`}, מתוך ${copies}.`
        : "הספר מושאל.";
  box.innerHTML = `<h3>השאלה</h3>${list}<p class="loan-state">${state}</p>
    ${note ? `<p class="loan-note" role="status">${note}</p>` : ""}
    ${me ? `<button type="button" class="link" data-my-loans>הספרים שלי</button>` : ""}
    <form novalidate${!many && out.some((o) => me && o.person === me.id) ? " hidden" : ""}>
      ${many ? `<label>מספר כרך<input inputmode="text" dir="ltr" autocomplete="off" value="${e(typed)}" /><small>מתוך ${ltr(now.vols!)}. אפשר גם ${ltr("5-7")}</small></label>` : ""}
      <button type="submit" class="loan-take">השאלה${me ? ` בשם ${e(me.name)}` : ""}</button>
    </form>`;
}

/** One call at a time. Asks for a name and a code when they are missing, and tries once more. */
export async function act<T extends { error?: string }>(call: (person: number) => Promise<T>): Promise<T | null> {
  if (busy) return null;
  let who = currentVisitor() ?? (await askWho());
  if (!who) return null;
  busy = true;
  try {
    let res = await call(who.id);
    if (res.error === "unauthorized" || res.error === "no_person") {
      if (res.error === "no_person") forgetVisitor();
      else keepToken(token("librarian") ? "librarian" : "library", null);
      who = await askWho();
      if (!who) return null;
      res = await call(who.id);
    }
    if (!res.error) return res;
    toast(errorText(res.error));
  } catch {
    toast("אין חיבור כרגע. בדקו את הרשת ונסו שוב.");
  } finally {
    busy = false;
  }
  return null;
}

async function borrow(book: BookDetail) {
  const many = (now?.vols ?? 1) > 1;
  let vols: number[] | null = null;
  if (many) {
    const input = root.querySelector<HTMLInputElement>("#loan input")!;
    vols = parseVols(input.value, now!.vols!);
    if (!vols) {
      toast(`הקלידו מספר כרך בין 1 ל-${now!.vols}`);
      return input.focus();
    }
  }
  const call = (close: number[] | null) => (person: number) =>
    rpc<Borrowed>("borrow", {
      p_token: token(),
      p_person: person,
      p_book: shelfId(book),
      p_vols: vols && `{${vols.join(",")}}`,
      p_close: close && `{${close.join(",")}}`,
    });
  let res = await act(call(null));
  if (res?.busy) {
    const who = res.busy.map((b) => `${b.vol ? `כרך ${b.vol}: ` : ""}${b.name}, מאז ${date(b.since)}`).join("\n");
    const one = res.busy.length === 1;
    const ok = confirm(
      `לפי הרישום הספר עדיין מושאל:\n${who}\n\nאם הוא אצלכם ביד, ${one ? "ההשאלה הקודמת תיסגר" : "ההשאלות הקודמות ייסגרו"} והספר יירשם אצלכם. להמשיך?`,
    );
    res = ok ? await act(call(res.busy.map((b) => b.id))) : null;
  }
  if (res && !res.busy) {
    dispatchEvent(new Event("mine"));
    const extra =
      res.max && res.count! > res.max ? ` יש עכשיו אצלך ${res.count} ספרים, והכמות המרבית היא ${res.max}.` : "";
    note = `<b>הושאל.</b>${res.due ? ` להחזיר עד ${e(date(res.due))}.` : ""}${extra}`;
    const input = root.querySelector<HTMLInputElement>("#loan input");
    if (input) input.value = "";
  }
  await showLoanSection(book, true);
}

async function giveBack(book: BookDetail, id: number) {
  const loan = now?.out.find((o) => o.id === id);
  const mine = loan?.person === currentVisitor()?.id;
  if (!mine && !confirm(`לרשום שהספר שאצל ${loan?.name} הוחזר?`)) return;
  const res = await act(() => rpc<{ error?: string }>("return_loans", { p_token: token(), p_ids: `{${id}}` }));
  if (res) {
    note = "<b>הוחזר.</b> תודה.";
    dispatchEvent(new Event("mine"));
  }
  await showLoanSection(book, true);
}

export function initLoans(view: HTMLElement, book: () => BookDetail | null, say: (text: string) => void) {
  [root, current, toast] = [view, book, say];
  view.addEventListener("submit", (ev) => {
    const form = (ev.target as HTMLElement).closest("#loan form");
    const b = current();
    if (!form || !b) return;
    ev.preventDefault();
    void borrow(b);
  });
  view.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    const b = current();
    const back = t.closest<HTMLElement>("[data-back]");
    if (back && b) void giveBack(b, Number(back.dataset.back));
    if (t.closest("[data-my-loans]")) openMyLoans();
    if (t.closest("[data-all-loans]")) {
      all = true;
      render();
    }
  });
  // Another name, or a first code on this device: the same book looks different
  addEventListener("visitor", () => {
    const b = current();
    if (b) void showLoanSection(b, true);
  });
}
