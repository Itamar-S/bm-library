// Borrowing from a book's page: who has it, "I'm taking it", and "it came back". One bar at the bottom of
// the page, always in sight; volumes and copies that are out are listed above it. Everything is on
// trust; the server only checks that this device entered the library code.

import { errorText, keepToken, refuse, token } from "../lib/access";
import { ask, calm, working } from "../lib/ask";
import { hebrewDate } from "../lib/hebrew-date";
import { isLate, parseVols } from "../lib/loans";
import { rpc } from "../lib/rest";
import { compressNumbers, escapeHtml as e } from "../lib/text";
import type { BookDetail } from "../lib/types";
import { askWho, currentVisitor, forgetVisitor } from "./sign-in";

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
let failed = false;
/** The last answer for each volume: a book that is opened again shows it at once. */
const known = new Map<number, BookLoans>();
let all = false;
let busy = false;

/** The volume on the shelf: the host of a bound work. */
const shelfId = (b: BookDetail) => Number(b.host?.id ?? b.id);

export async function showLoanSection(book: BookDetail) {
  const id = shelfId(book);
  now = known.get(id) ?? null;
  failed = false;
  render();
  const res = await rpc<BookLoans>("book_loans", { p_token: token(), p_book: id }).catch(() => null);
  if (res && !res.error) known.set(id, res);
  if (current()?.id !== book.id) return;
  if (res && JSON.stringify(res) === JSON.stringify(now)) return;
  now = res ? (res.error ? null : res) : now;
  failed = !now;
  // Nothing to say about a book the database does not lend
  if (res?.error) root.querySelector<HTMLElement>("#borrow")!.hidden = true;
  else render();
}

/** What was just done, shown before the database is asked again. */
function changed(book: BookDetail, out: Out[]) {
  if (!now) return;
  now = { ...now, out };
  known.set(shelfId(book), now);
  render();
}

const giveBackButton = (o: Out) =>
  o.id ? `<button type="button" class="loan-back" data-back="${o.id}">החזרה</button>` : "";
const dueText = (o: Out) =>
  o.due ? `<span${isLate(o.due) ? ` class="late"` : ""}>להחזיר עד ${e(date(o.due))}</span>` : "";

/** The volumes or copies that are out, each with its own way back. */
function listHtml({ out }: BookLoans, many: boolean, me: number | undefined): string {
  if (!out.some((o) => o.name))
    return many ? `<p>כרכים מושאלים: ${ltr([...new Set(out.map((o) => o.vol))].join(", "))}</p>` : "";
  const mine = (o: Out) => me !== undefined && o.person === me;
  const row = (o: Out) =>
    `<li><span>${o.vol ? `<b>כרך ${ltr(o.vol)}</b> ` : ""}${mine(o) ? "אצלך" : `אצל ${e(o.name)}`}<small>${dueText(o)}</small></span>${giveBackButton(o)}</li>`;
  const rows = [...out.filter(mine), ...out.filter((o) => !mine(o))];
  return `<ul class="loan-list">${rows
    .slice(0, all ? undefined : SHOWN)
    .map(row)
    .join(
      "",
    )}</ul>${rows.length > SHOWN && !all ? `<button type="button" class="link" data-all-loans>הצגת כל ${rows.length} המושאלים</button>` : ""}`;
}

/** What will be borrowed, as it is typed; until then, which volumes there are. */
function volsNote(text: string, vols: number): string {
  const chosen = parseVols(text, vols);
  if (!chosen) return `בספר הזה יש כרכים ${ltr(`1-${vols}`)}.`;
  return chosen.length === 1
    ? `יושאל כרך ${ltr(chosen[0]!)}.`
    : `יושאלו ${chosen.length} כרכים: ${ltr(compressNumbers(chosen))}.`;
}

/** How to write one volume or several, with examples this book has. */
function volHelpHtml(vols: number, typed: string): string {
  const few = Math.min(vols, 4);
  const rows: [string, string][] = [
    ["2", "רק כרך 2"],
    [`1-${few}`, few === 2 ? "שני הכרכים" : `כל הכרכים מ-1 עד ${few}`],
  ];
  if (vols > 2) rows.push(vols > 6 ? ["1, 3, 7", "רק שלושת הכרכים האלה"] : ["1, 3", "רק שני הכרכים האלה"]);
  return `<div class="vol-help" id="volHelp"><h4>אילו כרכים לקחת?</h4>
    <dl>${rows.map(([write, means]) => `<dt>${ltr(write)}</dt><dd>${means}</dd>`).join("")}</dl>
    <p role="status">${volsNote(typed, vols)}</p></div>`;
}

function render() {
  const list = root.querySelector<HTMLElement>("#loan");
  const bar = root.querySelector<HTMLElement>("#borrow");
  if (!list || !bar || !current()) return;
  list.hidden = true;
  if (!now) {
    bar.innerHTML = failed
      ? `<p class="loan-state">לא ניתן לבדוק כרגע אם הספר מושאל.</p><button type="button" class="loan-back" data-loan-again>ניסיון נוסף</button>`
      : `<div class="loan-wait skeleton" role="status" aria-label="טוען"><span></span><span></span></div>`;
    return;
  }
  const typed = bar.querySelector("input")?.value ?? "";
  const me = currentVisitor();
  const { out, copies, vols } = now;
  const many = (vols ?? 1) > 1;
  const gone = !many && out.length >= copies;
  const mine = many ? undefined : out.find((o) => me && o.person === me.id);
  // One book, one copy: the bar itself says who has it
  const one = !many && copies === 1 ? out[0] : undefined;
  const lent = new Set(out.map((o) => o.vol)).size;

  if (out.length && !one) {
    list.innerHTML = `<h3>מושאלים עכשיו</h3>${listHtml(now, many, me?.id)}`;
    list.hidden = !list.querySelector("p, li");
  }
  const state = mine
    ? "הספר אצלך"
    : one
      ? one.name
        ? `אצל ${e(one.name)}`
        : "הספר מושאל"
      : !out.length
        ? many
          ? "כל הכרכים פנויים"
          : "הספר פנוי"
        : many
          ? `${lent === 1 ? "כרך אחד מושאל" : `${lent} כרכים מושאלים`} מתוך ${vols}`
          : `${out.length === 1 ? "עותק אחד מושאל" : `${out.length} עותקים מושאלים`} מתוך ${copies}`;
  const about = mine || one ? dueText((mine ?? one)!) : me ? `על שם ${e(me.name)}` : "";
  const waited = bar.querySelector(".loan-wait");
  bar.innerHTML = `<p class="loan-state${mine ? " yours" : gone ? " gone" : ""}"><span>${state}${about ? `<small>${about}</small>` : ""}</span></p>
    ${mine || one ? giveBackButton((mine ?? one)!) : ""}
    ${
      mine
        ? ""
        : `<form novalidate>${
            many
              ? `<input inputmode="text" dir="ltr" autocomplete="off" aria-label="מספרי הכרכים" aria-describedby="volHelp" placeholder="כרך" value="${e(typed)}" />${volHelpHtml(vols!, typed)}`
              : ""
          }<button type="submit" class="loan-take${gone ? " quiet" : ""}">השאלה</button></form>`
    }`;
  if (waited && !calm()) for (const part of bar.children) part.animate({ opacity: [0, 1] }, 200);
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
    const input = root.querySelector<HTMLInputElement>("#borrow input")!;
    vols = parseVols(input.value, now!.vols!);
    if (!vols) return refuse(input);
  }
  const call = (close: number[] | null) => (person: number) =>
    rpc<Borrowed>("borrow", {
      p_token: token(),
      p_person: person,
      p_book: shelfId(book),
      p_vols: vols && `{${vols.join(",")}}`,
      p_close: close && `{${close.join(",")}}`,
    });
  let closed: number[] = [];
  let res = await act(call(null));
  if (res?.busy) {
    const names = res.busy.map((b) => `${b.vol ? `כרך ${b.vol}: ` : ""}${b.name}`).join("\n");
    const [first] = res.busy;
    const ok = await (res.busy.length === 1
      ? ask(`${first!.vol ? `כרך ${first!.vol}` : "הספר"} רשום אצל ${first!.name}. הוא אצלך ביד?`, {
          body: "הספר יעבור לשמך.",
          yes: "כן, הספר אצלי",
        })
      : ask("הכרכים האלה רשומים אצל אחרים. הם אצלך ביד?", {
          body: `${names}\nהכרכים יעברו לשמך.`,
          yes: "כן, הכרכים אצלי",
        }));
    closed = res.busy.map((b) => b.id);
    res = ok ? await act(call(res.busy.map((b) => b.id))) : null;
  }
  if (res && !res.busy) {
    dispatchEvent(new Event("mine"));
    const over = res.max && res.count! > res.max ? ` יש אצלך ${res.count} ספרים, והכמות המרבית היא ${res.max}.` : "";
    toast(`הושאל.${res.due ? ` להחזיר עד ${date(res.due)}.` : ""}${over}`);
    if (current()?.id === book.id) {
      const input = root.querySelector<HTMLInputElement>("#borrow input");
      if (input) input.value = "";
      const me = currentVisitor();
      const taken = (vols ?? [null]).map((vol) => ({ vol, person: me?.id, name: me?.name, due: res!.due }));
      const left = now?.out.filter((o) => !closed.includes(o.id!)) ?? [];
      changed(
        book,
        [...left, ...taken].sort((a, b) => (a.vol ?? 0) - (b.vol ?? 0)),
      );
    }
  }
  if (current()?.id === book.id) void showLoanSection(book);
}

async function giveBack(book: BookDetail, id: number) {
  const loan = now?.out.find((o) => o.id === id);
  const mine = loan?.person === currentVisitor()?.id;
  if (!mine && !(await ask(`הספר שאצל ${loan?.name} הוחזר?`, { yes: "כן, הוחזר" }))) return;
  const res = await act(() => rpc<{ error?: string }>("return_loans", { p_token: token(), p_ids: `{${id}}` }));
  if (res) {
    toast("הוחזר. תודה.");
    if (current()?.id === book.id) changed(book, now?.out.filter((o) => o.id !== id) ?? []);
    dispatchEvent(new Event("mine"));
  }
  if (current()?.id === book.id) void showLoanSection(book);
}

export function initLoans(view: HTMLElement, book: () => BookDetail | null, say: (text: string) => void) {
  [root, current, toast] = [view, book, say];
  view.addEventListener("submit", (ev) => {
    const form = (ev.target as HTMLElement).closest("#borrow form");
    const b = current();
    if (!form || !b) return;
    ev.preventDefault();
    void working(form.querySelector(".loan-take"), () => borrow(b));
  });
  view.addEventListener("input", (ev) => {
    const input = ev.target as HTMLInputElement;
    input.removeAttribute("aria-invalid");
    const note = input.closest(".borrow")?.querySelector(".vol-help p");
    if (note) note.innerHTML = volsNote(input.value, now!.vols!);
  });
  view.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    const b = current();
    const back = t.closest<HTMLElement>("[data-back]");
    if (back && b) void working(back, () => giveBack(b, Number(back.dataset.back)));
    if (t.closest("[data-loan-again]") && b) void showLoanSection(b);
    if (t.closest("[data-all-loans]")) {
      all = true;
      render();
    }
  });
  // Another name: the same book is now someone else's. Not only from this page's window: a name can also
  // change in another tab, or be forgotten on a library computer.
  addEventListener("person", render);
  // A name was chosen, perhaps with a first code: the database may say more now
  addEventListener("visitor", () => {
    const b = current();
    if (b) void showLoanSection(b);
  });
}
