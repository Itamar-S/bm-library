// One window for everyone who signs in: a person chooses their name, the librarian enters a password.
// Names are shown only after the library code, once per device. On a library computer the name is
// forgotten after a few idle minutes, so the next person does not act under it.

import { STORE } from "../config";
import { codeForm, errorText, keepToken, token, whoIs, type Role } from "../lib/access";
import { hebrewDate, hebrewDateTime } from "../lib/hebrew-date";
import { isLate } from "../lib/loans";
import { byGroup, findPeople, fullName, groupLabel, listName, sentTo, type Person } from "../lib/people";
import { rpc } from "../lib/rest";
import { escapeHtml as e } from "../lib/text";

export interface Visitor {
  id: number;
  name: string;
  kiosk: boolean;
  /** last activity, for a library computer */
  seen: number;
}

const KEY = `${STORE}.person`;
const IDLE = 3 * 60_000;
const SHOWN = 40;

let visitor: Visitor | null = null;
let button: HTMLButtonElement;
let people: Person[] = [];
let kiosk = false;
let chosen = false; // a name was picked since the window opened
let openBook: (id: string) => void = () => {};

const expired = (v: Visitor) => v.kiosk && Date.now() - v.seen > IDLE;

function keep(next: Visitor | null) {
  const other = next?.id !== visitor?.id;
  visitor = next;
  try {
    if (next) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
  } catch {
    // stays until the page closes
  }
  showButton();
  if (other) dispatchEvent(new Event("person"));
}

/** Tells the open book that the name changed. */
const announce = () => dispatchEvent(new Event("visitor"));

function recall() {
  const before = visitor?.id;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Visitor | null;
    visitor = saved && !expired(saved) ? saved : null;
    if (saved && !visitor) localStorage.removeItem(KEY);
  } catch {
    // keep what this page knows
  }
  showButton();
  if (visitor?.id !== before) dispatchEvent(new Event("person"));
}

function showButton() {
  button.textContent = visitor?.name ?? "התחברות";
  button.setAttribute("aria-label", visitor ? `${visitor.name}, החלפה או יציאה` : button.textContent);
}

// ---- The window

const dialog = document.createElement("dialog");
dialog.className = "access sign-in";
dialog.setAttribute("aria-labelledby", "signInTitle");

const LIBRARIAN = `<button type="button" class="btn" data-go="librarian">כניסת ספרן</button>`;
const CLOSE = `<button type="button" class="btn" data-go="close">סגירה</button>`;

function page(title: string, body: string) {
  dialog.innerHTML = `<div class="sign-in-page"><h2 id="signInTitle">${title}</h2>${body}</div>`;
}

function askCode(role: Role) {
  const own = role === "librarian";
  page(
    own ? "כניסת ספרן" : "התחברות",
    `<form>
      ${own ? "" : `<p class="muted">כדי לבחור שם צריך את קוד הספרייה. במכשיר הזה לא תצטרכו להזין אותו שוב.</p>`}
      <label>${own ? "סיסמת הספרן" : "קוד הספרייה"}<input type="password" autocomplete="current-password" dir="ltr" required /></label>
      <p class="access-error" role="alert"></p>
      <button type="submit" class="btn primary">כניסה</button>
    </form>
    <div class="sign-in-foot">${own ? `<button type="button" class="btn" data-go="names">חזרה</button>` : LIBRARIAN}${CLOSE}</div>`,
  );
  const form = dialog.querySelector("form")!;
  codeForm(form, role, () => void (own ? openDesk() : chooseName()));
  form.querySelector("input")!.focus();
}

const openDesk = () => location.assign("librarian.html");

async function toLibrarian() {
  const who = await whoIs("librarian").catch(() => null);
  if (who?.role) openDesk();
  else askCode("librarian");
}

async function chooseName() {
  chosen = false;
  page("התחברות", `<p class="muted">טוען את השמות…</p><div class="sign-in-foot">${CLOSE}</div>`);
  let res: { error?: string; kiosk: boolean; people: Person[] };
  try {
    res = await rpc("people", { p_token: token() });
    // A librarian's session that ended must not hide the code this device already has
    if (res.error && token("librarian")) {
      keepToken("librarian", null);
      res = await rpc("people", { p_token: token() });
    }
    // Whether this is a library computer is known by the device's own token
    kiosk = !!(await whoIs("library")).kiosk;
  } catch {
    page(
      "התחברות",
      `<p>אין חיבור כרגע. בדקו את הרשת ונסו שוב.</p><button type="button" class="btn primary" data-go="names">ניסיון נוסף</button><div class="sign-in-foot">${CLOSE}</div>`,
    );
    return;
  }
  if (!dialog.open) return;
  if (res.error) {
    if (token("library")) keepToken("library", null); // the code was changed
    return askCode("library");
  }
  people = res.people;
  if (!people.length) {
    page("התחברות", `<p>רשימת השמות עוד לא הוזנה. פנו לספרן.</p><div class="sign-in-foot">${LIBRARIAN}${CLOSE}</div>`);
    return;
  }
  page(
    "מי אתם?",
    `<label>חיפוש לפי שם<input type="search" autocomplete="off" /></label>
    <div class="names" id="names"></div>
    <div class="sign-in-foot">${LIBRARIAN}${CLOSE}</div>`,
  );
  const input = dialog.querySelector("input")!;
  input.addEventListener("input", () => showNames(input.value));
  showNames("");
  input.focus();
}

const nameButton = (p: Person, withGroup: boolean) =>
  `<li><button type="button" data-name="${p.id}">${e(listName(p))}${withGroup ? `<small>${e(groupLabel(p.group))}</small>` : ""}</button></li>`;

function showNames(query: string) {
  const box = dialog.querySelector("#names")!;
  if (query.trim()) {
    const found = findPeople(people, query);
    box.innerHTML = found.length
      ? `<ul>${found
          .slice(0, SHOWN)
          .map((p) => nameButton(p, true))
          .join("")}</ul>${found.length > SHOWN ? `<p class="muted">הקלידו עוד אות כדי לצמצם.</p>` : ""}`
      : `<p class="muted">לא נמצא שם כזה. אם אתם לא ברשימה, פנו לספרן.</p>`;
  } else
    box.innerHTML = byGroup(people)
      .map(
        (g) =>
          `<details><summary>${e(groupLabel(g.name))}<small>${g.people.length}</small></summary><ul>${g.people.map((p) => nameButton(p, false)).join("")}</ul></details>`,
      )
      .join("");
}

interface MyLoan {
  id: number;
  book_id: number;
  vol: number | null;
  borrowed_at: string;
  due_at: string | null;
  returned_at: string | null;
  code: string | null;
  title: string | null;
}
interface MyLoans {
  error?: string;
  max: number | null;
  open: MyLoan[];
  returned: MyLoan[];
}

const date = (iso: string) => e(hebrewDate(new Date(iso)));

/** What is out under this name, and what came back. */
async function showLoans(message = "") {
  const who = visitor!;
  const foot = `<div class="sign-in-foot"><button type="button" class="btn" data-go="me">חזרה</button>${CLOSE}</div>`;
  if (!message) page("הספרים שלי", `<p class="muted">טוען…</p>${foot}`);
  const res = await rpc<MyLoans>("my_loans", { p_token: token(), p_person: who.id }).catch(() => null);
  if (!dialog.open || visitor?.id !== who.id) return;
  if (!res) return page("הספרים שלי", `<p>אין חיבור כרגע. בדקו את הרשת ונסו שוב.</p>${foot}`);
  if (res.error) {
    if (res.error === "no_person") keep(null);
    return void chooseName(); // asks for the code again when it was changed
  }
  const row = (l: MyLoan) => `<li><button type="button" class="my-book" data-loan-book="${l.book_id}">
      <span>${e(l.title ?? "ללא שם")}${l.vol ? `, כרך ${l.vol}` : ""}</span>
      <small><bdi dir="ltr">${e(l.code)}</bdi> · ${
        l.returned_at
          ? `${date(l.borrowed_at)} עד ${date(l.returned_at)}`
          : `מאז ${date(l.borrowed_at)}${l.due_at ? ` · <span${isLate(l.due_at) ? ` class="late"` : ""}>${isLate(l.due_at) ? "באיחור, היה להחזיר עד" : "להחזיר עד"} ${date(l.due_at)}</span>` : ""}`
      }</small></button>
      ${l.returned_at ? "" : `<button type="button" class="loan-back" data-return="${l.id}">החזרה</button>`}</li>`;
  const over = res.max && res.open.length > res.max ? ` הכמות המרבית היא ${res.max}.` : "";
  page(
    "הספרים שלי",
    `<div class="names my-books">
      ${message ? `<p role="status"><b>${message}</b></p>` : ""}
      <p class="muted">${res.open.length ? `מושאלים עכשיו: ${res.open.length}.${over}` : "אין אצלך ספרים מושאלים."}</p>
      <ul>${res.open.map(row).join("")}</ul>
      ${res.returned.length ? `<details><summary>ספרים שהוחזרו<small>${res.returned.length}</small></summary><ul>${res.returned.map(row).join("")}</ul></details>` : ""}
    </div>${foot}`,
  );
}

interface MyMessage {
  id: number;
  body: string;
  everyone: boolean;
  /** the groups it came through; null when it was sent to this person by name */
  via: string | null;
  sent_at: string;
  read_at: string | null;
}

/** Messages from the librarian. Seeing them here is reading them. */
async function showMessages() {
  const who = visitor!;
  const foot = `<div class="sign-in-foot"><button type="button" class="btn" data-go="me">חזרה</button>${CLOSE}</div>`;
  page("הודעות", `<p class="muted">טוען…</p>${foot}`);
  const args = { p_token: token(), p_person: who.id };
  const res = await rpc<{ error?: string; rows: MyMessage[] }>("my_messages", args).catch(() => null);
  if (!dialog.open || visitor?.id !== who.id) return;
  if (!res) return page("הודעות", `<p>אין חיבור כרגע. בדקו את הרשת ונסו שוב.</p>${foot}`);
  if (res.error) {
    if (res.error === "no_person") keep(null);
    return void chooseName();
  }
  page(
    "הודעות",
    `<div class="names">${
      res.rows.length
        ? `<ul class="messages">${res.rows
            .map(
              (m) => `<li${m.read_at ? "" : ` class="is-new"`}>${m.read_at ? "" : `<i class="badge new">חדשה</i>`}
                <p>${e(m.body)}</p><small><b>${e(sentTo(m.everyone, m.via))}</b> · ${e(hebrewDateTime(new Date(m.sent_at)))}</small></li>`,
            )
            .join("")}</ul>`
        : `<p class="muted">אין לך הודעות.</p>`
    }</div>${foot}`,
  );
  const fresh = res.rows.filter((m) => !m.read_at).map((m) => m.id);
  if (!fresh.length) return;
  await rpc("read_messages", { ...args, p_ids: `{${fresh.join(",")}}` }).catch(() => null);
  dispatchEvent(new Event("mine"));
}

async function giveBack(id: number, button: HTMLButtonElement) {
  button.disabled = true;
  const res = await rpc<{ error?: string }>("return_loans", { p_token: token(), p_ids: `{${id}}` }).catch(() => null);
  announce();
  dispatchEvent(new Event("mine"));
  await showLoans(!res ? "אין חיבור כרגע. נסו שוב." : res.error ? errorText(res.error) : "הספר הוחזר. תודה.");
}

function showVisitor() {
  page(
    `שלום, ${e(visitor!.name)}`,
    `${visitor!.kiosk ? `<p class="muted">במחשב הזה השם נמחק אחרי 3 דקות בלי שימוש.</p>` : ""}
    <button type="button" class="btn primary" data-go="loans">הספרים שלי</button>
    <button type="button" class="btn" data-go="messages">הודעות</button>
    <button type="button" class="btn" data-go="names">החלפת שם</button>
    <button type="button" class="btn" data-go="out">יציאה</button>
    <div class="sign-in-foot">${LIBRARIAN}${CLOSE}</div>`,
  );
}

function open() {
  recall(); // another tab may have changed it
  if (!dialog.open) dialog.showModal();
  if (visitor) showVisitor();
  else void chooseName();
}

export const currentVisitor = () => {
  if (visitor && expired(visitor)) keep(null);
  return visitor;
};

export function forgetVisitor() {
  keep(null);
}

export function openMyLoans() {
  if (!currentVisitor()) return;
  if (!dialog.open) dialog.showModal();
  void showLoans();
}

export function openMyMessages() {
  if (!currentVisitor()) return;
  if (!dialog.open) dialog.showModal();
  void showMessages();
}

/** Opens the window for choosing a name. Null when it was closed without one. */
export function askWho(): Promise<Visitor | null> {
  const before = visitor;
  keep(null);
  if (!dialog.open) dialog.showModal();
  void chooseName();
  return new Promise((resolve) =>
    dialog.addEventListener(
      "close",
      () => {
        if (!visitor && before && !expired(before)) keep(before);
        resolve(chosen ? visitor : null);
      },
      { once: true },
    ),
  );
}

dialog.addEventListener("click", (ev) => {
  const target = (ev.target as HTMLElement).closest<HTMLElement>(
    "[data-go], [data-name], [data-return], [data-loan-book]",
  );
  if (!target) return;
  const { return: back, loanBook } = target.dataset;
  if (back) return void giveBack(Number(back), target as HTMLButtonElement);
  if (loanBook) {
    dialog.close();
    return openBook(loanBook);
  }
  const person = people.find((p) => p.id === Number(target.dataset.name));
  if (person) {
    keep({ id: person.id, name: fullName(person), kiosk, seen: Date.now() });
    chosen = true;
    dialog.close();
    return announce();
  }
  const go = target.dataset.go;
  if (go === "names") void chooseName();
  else if (go === "loans") void showLoans();
  else if (go === "messages") void showMessages();
  else if (go === "me") showVisitor();
  else if (go === "librarian") void toLibrarian();
  else {
    if (go === "out") keep(null);
    dialog.close();
    if (go === "out") announce();
  }
});

export function initSignIn(target: HTMLButtonElement, showBook: (id: string) => void) {
  button = target;
  openBook = showBook;
  document.body.append(dialog);
  recall();
  button.addEventListener("click", open);
  addEventListener("storage", (ev) => {
    if (ev.key === KEY) recall();
  });
  // A library computer: activity keeps the name, quiet forgets it
  let last = 0;
  const active = () => {
    if (!visitor?.kiosk || Date.now() - last < 5000) return;
    last = Date.now();
    if (expired(visitor)) keep(null);
    else keep({ ...visitor, seen: last });
  };
  for (const type of ["pointerdown", "keydown", "wheel"]) addEventListener(type, active, { passive: true });
  setInterval(() => {
    if (!visitor?.kiosk) return;
    recall();
    if (!visitor && dialog.open) dialog.close();
  }, 10_000);
}
