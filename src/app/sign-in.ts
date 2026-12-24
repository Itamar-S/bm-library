// One window for everyone who signs in: a person chooses their name, the librarian enters a password.
// Names are shown only after the library code, once per device. On a library computer the name is
// forgotten after a few idle minutes, so the next person does not act under it.

import { STORE } from "../config";
import { codeForm, errorText, keepToken, MARK, token, type Role, type Who } from "../lib/access";
import { DEFAULT_ABOUT } from "../lib/about";
import { ask, calm, EASE, foldAway, waitingRows, working } from "../lib/ask";
import { DateRange } from "../lib/date-range";
import { hebrewDate, hebrewDateTime } from "../lib/hebrew-date";
import {
  DESKS,
  describeDevice,
  inquiryRow,
  sentBy,
  TOPICS,
  whoIn,
  type DeskName,
  type MyInquiry,
  type Topic,
} from "../lib/inquiries";
import { isLate } from "../lib/loans";
import { byGroup, findPeople, fullName, groupLabel, listName, sentTo, type Person } from "../lib/people";
import { markup, type PlaceName } from "../lib/markup";
import { rpc } from "../lib/rest";
import { escapeHtml as e, normalizeText } from "../lib/text";

export interface Visitor {
  id: number;
  name: string;
  kiosk: boolean;
  /** last activity, for a library computer */
  seen: number;
}

const KEY = `${STORE}.person`;
/** What waits for this visitor, as numbers on the name button and in the menu. */
export interface Counts {
  out: number;
  late: number;
  unread: number;
  /** answers to inquiries, not seen yet */
  replies: number;
}
export const NOTHING: Counts = { out: 0, late: 0, unread: 0, replies: 0 };
let counts = NOTHING;

const IDLE = 3 * 60_000;
const SHOWN = 40;

let visitor: Visitor | null = null;
let button: HTMLButtonElement;
let people: Person[] = [];
let kiosk = false;
let chosen = false; // a name was picked since the window opened
let openBook: (id: string) => void = () => {};
/** The last answers for this visitor: shown at once while the database is asked again. */
let myLoans: MyLoans | null = null;
let myMessages: MyMessages | null = null;
let myInquiries: MyInquiries | null = null;

const expired = (v: Visitor) => v.kiosk && Date.now() - v.seen > IDLE;

function keep(next: Visitor | null) {
  const other = next?.id !== visitor?.id;
  visitor = next;
  if (other) myLoans = myMessages = myInquiries = null;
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
  if (visitor?.id === before) return;
  myLoans = myMessages = myInquiries = null;
  dispatchEvent(new Event("person"));
}

const newMessages = (n: number) => (n === 1 ? "הודעה חדשה" : `${n} הודעות חדשות`);
const newReplies = (n: number) => (n === 1 ? "עדכון בפנייה שלך" : `${n} עדכונים בפניות שלך`);
const lateBooks = (n: number) => (n === 1 ? "ספר אחד באיחור" : `${n} ספרים באיחור`);

function showButton() {
  const { late, unread, replies } = visitor ? counts : NOTHING;
  const name = visitor?.name ?? "התחברות";
  const waiting = [
    unread ? newMessages(unread) : "",
    replies ? newReplies(replies) : "",
    late ? lateBooks(late) : "",
  ].filter(Boolean);
  const label = visitor ? [name, ...waiting, "החלפת משתמש או יציאה"].join(", ") : name;
  if (button.getAttribute("aria-label") === label) return;
  button.innerHTML = `<span>${e(name)}</span>${waiting.length ? `<i class="badge ${late ? "late" : "new"}">${late + unread + replies}</i>` : ""}`;
  button.setAttribute("aria-label", label);
}

export function showCounts(now: Counts) {
  counts = now;
  showButton();
  const menu = dialog.open && dialog.querySelector(".menu");
  if (menu) menu.innerHTML = menuHtml();
}

// ---- The window

const dialog = document.createElement("dialog");
dialog.className = "access sign-in";
dialog.setAttribute("aria-labelledby", "signInTitle");

const LIBRARIAN = `<button type="button" class="btn" data-go="librarian">כניסת ספרן</button>`;
const CLOSE = `<button type="button" class="btn" data-go="close">סגירה</button>`;

const BACK = `<button type="button" class="btn" data-go="me">חזרה</button>`;
const OFFLINE = `<p>אין חיבור כרגע. בדקו את הרשת ונסו שוב.</p>`;
const waiting = (rows: number) => `<ul class="waiting-list" role="status" aria-label="טוען">${waitingRows(rows)}</ul>`;

/** The page in the window. An answer that arrives after it was left must not replace what is there now. */
let turn = 0;

function openWindow(draw: () => void) {
  if (!dialog.open) {
    endFold?.();
    for (const a of resizing) a.cancel();
    dialog.replaceChildren();
  }
  // Show the first page in one layout, without focusing an empty dialog first.
  draw();
  if (!dialog.open) {
    dialog.querySelector("h2")!.setAttribute("autofocus", "");
    dialog.showModal();
    // Phones open the keyboard only for a field that gets the focus during the tap itself
    const code = dialog.querySelector<HTMLInputElement>(".code-form input");
    const search = dialog.querySelector<HTMLInputElement>('input[type="search"]');
    if (code) code.focus();
    else if (search) focusField(search);
  }
}

/** Redrawing a page does not animate; a new one takes the place of the last, which fades out under it. */
function page(title: string, body: string, { list = false, foot = CLOSE, redraw = false, back = false } = {}): number {
  const old = dialog.querySelector<HTMLElement>(".sign-in-page:not(.is-old)");
  const scroll = redraw ? (old?.querySelector(".names")?.scrollTop ?? 0) : 0;
  const animate = old && !calm();
  endFold?.();
  const [before, tall] = animate ? [dialog.getBoundingClientRect().height, old.offsetHeight] : [0, 0];
  const motion = !old || redraw ? "" : back ? " is-new is-back" : " is-new";
  // The last page stays in its place while it fades, scrolled as it was
  dialog.querySelector(".is-old")?.remove();
  if (animate && !redraw) leave(old, tall, back);
  else old?.remove();
  dialog.classList.toggle("is-list", list);
  dialog.insertAdjacentHTML(
    "afterbegin",
    `<div class="sign-in-page${motion}"><h2 id="signInTitle" tabindex="-1">${title}</h2>${body}<div class="sign-in-foot">${foot}</div></div>`,
  );
  if (redraw) dialog.querySelector(".names")?.scrollTo(0, scroll);
  // What had the keyboard is gone: go on from the title
  else if (dialog.open) dialog.querySelector("h2")!.focus({ preventScroll: true });
  if (animate) glide(before);
  return ++turn;
}

const GLIDE = { duration: 420, easing: EASE };
let resizing: Animation[] = [];
/**
 * The window glides from one height to another on the compositor: it is scaled, and the pages in it are scaled
 * back, so text keeps its size. The buttons at the bottom move along with its edge.
 */
function glide(before: number, after = dialog.offsetHeight, hold = false) {
  for (const a of resizing) a.cancel();
  resizing = [];
  const laid = dialog.offsetHeight;
  if (!laid || Math.abs(before - after) < 1) return;
  const timing: KeyframeAnimationOptions = { ...GLIDE, fill: hold ? "forwards" : "none" };
  const [from, to] = [before / laid, after / laid];
  // The space above the page is scaled with the window as well, so the page is also moved back
  const above = (dialog.firstElementChild as HTMLElement).offsetTop + dialog.clientTop;
  const inverse = Array.from({ length: 9 }, (_, i) => {
    const scale = from + ((to - from) * i) / 8;
    return { scale: `1 ${1 / scale}`, translate: `0 ${above / scale - above}px` };
  });
  const foot = dialog.querySelector(".sign-in-page:not(.is-old) .sign-in-foot")!;
  const cut = (px: number) => `inset(-8px -24px ${px}px)`;
  resizing = [
    dialog.animate({ scale: [`1 ${from}`, `1 ${to}`] }, timing),
    // Meanwhile the pages stand out of the window, and that must not bring a scroll bar
    dialog.animate({ overflow: ["clip", "clip"] }, timing),
    ...[...dialog.children].map((p) => p.animate(inverse, timing)),
    foot.animate({ translate: [`0 ${before - laid}px`, `0 ${after - laid}px`] }, timing),
    // What is above the buttons ends where they are, or it would show behind them
    foot.previousElementSibling!.animate({ clipPath: [cut(laid - before), cut(laid - after)] }, timing),
  ];
}

/** Ends a fold that is still moving. */
let endFold: (() => void) | undefined;

/** A list folds without a new layout in every frame: it is laid out once, then uncovered while what is under it moves. */
function fold(group: HTMLDetailsElement) {
  endFold?.();
  const opening = !group.open;
  const list = group.querySelector("ul")!;
  const before = dialog.offsetHeight;
  const shut = opening ? group.offsetHeight : 0;
  group.open = !group.open;
  const after = dialog.offsetHeight;
  const height = opening ? group.offsetHeight - shut : 0;
  if (calm()) return;
  // Closing is played with the list still in its place
  if (!opening) group.open = true;
  const size = opening ? height : list.offsetHeight;
  const timing: KeyframeAnimationOptions = { ...GLIDE, fill: opening ? "none" : "forwards" };
  const way = <T>(shown: T, hidden: T) => (opening ? [hidden, shown] : [shown, hidden]);
  const moves = [list.animate({ clipPath: way("inset(0)", "inset(0 0 100%)"), opacity: way(1, 0) }, timing)];
  for (let next = group.nextElementSibling; next; next = next.nextElementSibling)
    moves.push(next.animate({ translate: way("0 0", `0 ${-size}px`) }, timing));
  group.classList.toggle("is-closing", !opening);
  glide(before, after, !opening);
  endFold = () => {
    endFold = undefined;
    group.classList.remove("is-closing");
    if (!opening) group.open = false;
    for (const a of [...moves, ...(opening ? [] : resizing)]) a.cancel();
  };
  const end = endFold;
  moves[0]!.finished.then(
    () => endFold === end && end(),
    () => {},
  );
}

/** The last page goes out the other way while the new one comes in. */
function leave(old: HTMLElement, height: number, back: boolean) {
  old.className = "sign-in-page is-old";
  old.inert = true;
  old.style.height = `${height}px`;
  old.querySelector("h2")!.removeAttribute("id");
  const to = { opacity: 0, transform: `translateX(${back ? -24 : 24}px)` };
  old.animate(to, { duration: 180, easing: "ease-out", fill: "forwards" }).finished.then(
    () => old.remove(),
    () => old.remove(),
  );
}

/** On a touch screen the keyboard would cover the list that is there to choose from. */
const focusField = (input: HTMLInputElement) => {
  if (dialog.open && matchMedia("(pointer: fine)").matches) input.focus();
};

function askCode(role: Role) {
  const own = role === "librarian";
  page(
    own ? "כניסת ספרן" : "התחברות",
    `${MARK}<form class="code-form">
      ${own ? "" : `<p class="muted">מזינים את הקוד פעם אחת בכל מכשיר.</p>`}
      <label><span class="sr-only">${own ? "סיסמה" : "קוד הספרייה"}</span><input type="password" autocomplete="current-password" dir="ltr" placeholder="${own ? "סיסמה" : "קוד הספרייה"}" required /></label>
      <p class="access-error" role="alert"></p>
      <button type="submit" class="btn primary">כניסה</button>
    </form>`,
    { foot: `${own ? `<button type="button" class="btn" data-go="back">חזרה</button>` : LIBRARIAN}${CLOSE}` },
  );
  const form = dialog.querySelector("form")!;
  codeForm(form, role, () => void (own ? openDesk() : chooseName()));
  form.querySelector("input")!.focus();
}

const openDesk = () => location.assign("librarian.html");

/** The librarian's page itself asks for the password when the session has ended. */
const toLibrarian = () => (token("librarian") ? openDesk() : askCode("librarian"));

async function askPeople() {
  const ask = () => rpc<{ error?: string; kiosk: boolean; people: Person[] }>("people", { p_token: held() });
  // The device's own code says whether this is a library computer, so it goes first
  const held = () => token("library") ?? token();
  let res = await ask();
  if (res.error && token("library")) {
    keepToken("library", null); // the code was changed
    if (token()) res = await ask();
  }
  return res;
}

/** Known before the first tap: a library that is not open to everyone wants a code from this device. */
let locked = false;
const askLocked = () =>
  rpc<Who>("whoami", { p_token: null }).then(
    (who) => (locked = !who.open),
    () => {},
  );

async function chooseName() {
  chosen = false;
  const coded = locked && !people.length && !token();
  if (people.length) showNamePage();
  else if (coded) askCode("library");
  else page("מי אתם?", waiting(6), { list: true });
  const now = turn;
  const res = await askPeople().catch(() => null);
  if (!dialog.open || now !== turn) return;
  if (coded && (!res || res.error)) return;
  if (!res) {
    if (people.length) return;
    const again = `<button type="button" class="btn primary" data-go="names">ניסיון נוסף</button>`;
    return void page("התחברות", OFFLINE + again);
  }
  if (res.error) {
    people = [];
    return askCode("library");
  }
  kiosk = res.kiosk;
  if (!res.people.length) {
    page("התחברות", `<p>רשימת השמות עוד לא הוזנה. פנו לספרן.</p>`, { foot: LIBRARIAN + CLOSE });
    return;
  }
  const same = JSON.stringify(people) === JSON.stringify(res.people);
  if (same) return;
  const shown = people.length > 0;
  people = res.people;
  if (shown) showNames(dialog.querySelector("input")!.value);
  else showNamePage();
}

function showNamePage() {
  page(
    "מי אתם?",
    `<label>חיפוש לפי שם<input type="search" autocomplete="off" enterkeyhint="search" /></label>
    <div class="names" id="names"></div>`,
    { list: true, foot: LIBRARIAN + CLOSE },
  );
  const input = dialog.querySelector("input")!;
  input.addEventListener("input", () => showNames(input.value));
  showNames("");
  focusField(input);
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
    return;
  }
  const groups = byGroup(people);
  box.innerHTML = groups
    .map(
      (g) => `<details><summary>${e(groupLabel(g.name))}<small>${g.people.length}</small></summary><ul></ul></details>`,
    )
    .join("");
  // The names of a group are made when it is first opened
  for (const [i, group] of box.querySelectorAll("details").entries())
    group.firstElementChild!.addEventListener(
      "click",
      () => (group.lastElementChild!.innerHTML = groups[i]!.people.map((p) => nameButton(p, false)).join("")),
      { once: true },
    );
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
  /** books that came back and were taken off this list; the librarian still sees them */
  hidden?: number;
}

const date = (iso: string) => e(hebrewDate(new Date(iso)));
/** So few books that came back are shown at once; more wait behind a tap. */
const FEW = 3;

const askLoans = (who: Visitor) => rpc<MyLoans>("my_loans", { p_token: token(), p_person: who.id }).catch(() => null);
const askMessages = (who: Visitor) =>
  rpc<MyMessages>("my_messages", { p_token: token(), p_person: who.id }).catch(() => null);

/** Shows the last answer at once, or grey rows, and then the new one. */
async function showMine<T extends { error?: string }>(
  title: string,
  last: T | null,
  ask: (who: Visitor) => Promise<T | null>,
  draw: (res: T, redraw: boolean) => void,
): Promise<T | null> {
  const who = visitor!;
  if (last) draw(last, false);
  else page(title, waiting(2), { list: true, foot: BACK + CLOSE });
  const now = turn;
  const res = await ask(who);
  // An answer that comes while the window is still moving waits for it
  await Promise.allSettled(dialog.getAnimations().map((a) => a.finished));
  if (!dialog.open || visitor?.id !== who.id || now !== turn) return null;
  if (!res) {
    if (!last) page(title, OFFLINE, { list: true, foot: BACK + CLOSE });
    return null;
  }
  if (res.error) {
    if (res.error === "no_person") keep(null);
    void chooseName(); // asks for the code again when it was changed
    return null;
  }
  if (JSON.stringify(res) !== JSON.stringify(last)) draw(res, !!last);
  return res;
}

const loanDates = (l: MyLoan) => {
  if (l.returned_at) return `<span>${date(l.borrowed_at)} עד ${date(l.returned_at)}</span>`;
  const late = isLate(l.due_at);
  const due = `<span${late ? ` class="late"` : ""}>${late ? "באיחור, היה להחזיר עד" : "להחזיר עד"} ${date(l.due_at!)}</span>`;
  return `<span>מאז ${date(l.borrowed_at)}</span>${l.due_at ? due : ""}`;
};

const loanRow = (
  l: MyLoan & { hidden?: boolean },
) => `<li${l.hidden ? ` class="is-hidden"` : ""}><button type="button" class="my-book" data-loan-book="${l.book_id}">
      <span>${e(l.title ?? "ללא שם")}${l.vol ? `, כרך ${l.vol}` : ""}</span>
      <small class="facts-line"><bdi dir="ltr">${e(l.code)}</bdi>${loanDates(l)}</small></button>
      ${
        l.returned_at
          ? `<span class="tidy-pair">${
              l.hidden
                ? `<button type="button" class="tidy" data-unhide="loan:${l.id}" aria-label="החזרה לרשימה">הצגה</button>`
                : `<button type="button" class="tidy" data-hide="loan:${l.id}" aria-label="הסתרה מהרשימה">הסתרה</button>`
            }<button type="button" class="tidy" data-drop-loan="${l.id}" aria-label="מחיקה מהרשימה">מחיקה</button></span>`
          : `<button type="button" class="loan-back" data-return="${l.id}">החזרה</button>`
      }</li>`;

/** A line under a list: hide all of it, or bring back what was hidden. */
const tidyLine = (kind: "loan" | "message", shown: number, hidden = 0) => {
  const all = shown > 1 ? `<button type="button" class="tidy" data-hide="${kind}:all">הסתרת כולם</button>` : "";
  const back = hidden
    ? `<button type="button" class="tidy" data-unhide="${kind}">החזרת ${hidden === 1 ? "אחד שהוסתר" : `${hidden} שהוסתרו`}</button>`
    : "";
  const drop =
    kind === "loan" && shown > 1 ? `<button type="button" class="tidy" data-drop-loan="all">מחיקת כולם</button>` : "";
  return all || back ? `<p class="tidy-line">${all}${drop}${back}</p>` : "";
};

/** What is out under this name, and what came back. */
function drawLoans(res: MyLoans, redraw: boolean, message = "", failed = false) {
  myLoans = res;
  const over = res.max && res.open.length > res.max ? ` הכמות המרבית היא ${res.max}.` : "";
  page(
    "הספרים שלי",
    `<div class="names my-books">
      ${message ? `<p class="${failed ? "failed" : "done"}" role="${failed ? "alert" : "status"}">${message}</p>` : ""}
      <div class="my-books-head"><p class="muted">${res.open.length ? `מושאלים עכשיו: ${res.open.length}.${over}` : "אין אצלך ספרים מושאלים."}</p>
      ${res.open.length + res.returned.length + (res.hidden ?? 0) ? `<button type="button" class="tidy find-mine" data-go="find">חיפוש וסינון</button>` : ""}</div>
      <ul>${res.open.map(loanRow).join("")}</ul>
      ${res.open.length > 1 ? `<p class="tidy-line"><button type="button" class="loan-back" data-return-all>החזרת כל ${res.open.length} הספרים</button></p>` : ""}
      ${res.returned.length ? `<details${res.returned.length > FEW ? "" : " open"}><summary>ספרים שהוחזרו<small>${res.returned.length}</small></summary><ul>${res.returned.map(loanRow).join("")}</ul>${tidyLine("loan", res.returned.length)}</details>` : ""}
      ${res.hidden ? tidyLine("loan", 0, res.hidden) : ""}
    </div>`,
    { list: true, foot: BACK + CLOSE, redraw },
  );
}

const showLoans = () => showMine("הספרים שלי", myLoans, askLoans, drawLoans);

// ------------------------------------------------------------------ searching one's own books

interface PastLoan extends MyLoan {
  hidden: boolean;
}
type LoanState = "all" | "open" | "returned" | "hidden";
const STATES: [LoanState, string][] = [
  ["all", "הכול"],
  ["open", "מושאלים"],
  ["returned", "הוחזרו"],
  ["hidden", "מוסתרים"],
];
const FOUND_MAX = 200;
let pastLoans: PastLoan[] = [];
const filter = { text: "", state: "all" as LoanState, order: "new" };

/** One day, or a range; a loan fits when the book was out at any time in it. */
const dates = new DateRange();

/** Dates, the ready ranges, the calendar and the order: everything under "תאריכים וסדר" */
function moreHtml(): string {
  return `${dates.html()}
      <label>סדר<select name="order">
        <option value="new"${filter.order === "new" ? " selected" : ""}>מהחדש לישן</option>
        <option value="old"${filter.order === "old" ? " selected" : ""}>מהישן לחדש</option>
        <option value="name"${filter.order === "name" ? " selected" : ""}>לפי שם</option>
      </select></label>`;
}

function drawMore() {
  const box = dialog.querySelector<HTMLElement>(".loan-search-more");
  if (box) box.innerHTML = moreHtml();
  const toggle = dialog.querySelector('[data-go="more"]');
  if (toggle) toggle.textContent = moreLabel();
  drawFound();
}

dialog.addEventListener("click", (ev) => {
  const box = dialog.querySelector<HTMLElement>(".loan-search-more");
  if (box) dates.tap(ev, box, drawMore);
});

const askPast = (who: Visitor) =>
  rpc<{ error?: string; rows: PastLoan[] }>("my_loan_history", { p_token: token(), p_person: who.id }).catch(
    () => null,
  );
const searching = () => !!dialog.querySelector(".loan-search");

/** The loans that fit what was chosen. A loan fits the dates when it was out at any time between them. */
function found(): PastLoan[] {
  const words = normalizeText(filter.text).split(" ").filter(Boolean);
  const from = dates.start ?? -Infinity;
  const to = dates.end ?? Infinity;
  const rows = pastLoans.filter((l) => {
    const state = l.hidden ? "hidden" : l.returned_at ? "returned" : "open";
    if (filter.state === "all" ? state === "hidden" : state !== filter.state) return false;
    if (Date.parse(l.borrowed_at) >= to) return false;
    if (l.returned_at && Date.parse(l.returned_at) < from) return false;
    const text = normalizeText(`${l.title ?? ""} ${l.code ?? ""}`);
    return words.every((w) => text.includes(w));
  });
  const name = (l: PastLoan) => l.title ?? "";
  if (filter.order === "old") rows.reverse();
  else if (filter.order === "name") rows.sort((a, b) => name(a).localeCompare(name(b), "he"));
  return rows;
}

function drawFound() {
  const list = dialog.querySelector(".loan-search-list");
  if (!list) return;
  const rows = found();
  const hidden = pastLoans.filter((l) => l.hidden).length;
  const none = pastLoans.length
    ? filter.state === "hidden" && !hidden
      ? "לא הסתרת ספרים."
      : "לא נמצאו ספרים."
    : "עוד לא שאלת ספרים.";
  dialog.querySelector(".found")!.textContent = rows.length
    ? rows.length === 1
      ? "נמצא ספר אחד."
      : `נמצאו ${rows.length.toLocaleString("he")} ספרים.${rows.length > FOUND_MAX ? ` מוצגים ${FOUND_MAX} הראשונים.` : ""}`
    : none;
  list.querySelector("ul")!.innerHTML = rows.slice(0, FOUND_MAX).map(loanRow).join("");
  for (const b of dialog.querySelectorAll<HTMLElement>("[data-state]"))
    b.setAttribute("aria-checked", String(b.dataset.state === filter.state));
}

/** Dates and order fold away, so the list keeps the room on a phone */
let more = false;
const moreLabel = () => {
  const set = [dates.line(), filter.order !== "new" ? "סדר" : ""].filter(Boolean);
  return set.length ? `סינון: ${set.join(", ")}` : "תאריכים וסדר";
};

function drawSearch(redraw = false) {
  const states = STATES.map(
    ([key, label]) =>
      `<button type="button" role="radio" data-state="${key}" aria-checked="${key === filter.state}">${label}</button>`,
  ).join("");
  page(
    "חיפוש בספרים שלי",
    `<div class="loan-search">
      <input type="search" name="text" aria-label="חיפוש לפי שם ספר או מספר קטלוגי" placeholder="שם ספר או מספר קטלוגי" autocomplete="off" enterkeyhint="search" value="${e(filter.text)}" />
      <div class="modes" role="radiogroup" aria-label="אילו ספרים">${states}</div>
      <div class="loan-search-bar"><p class="muted found" role="status"></p>
        <button type="button" class="tidy" data-go="more" aria-expanded="${more}">${moreLabel()}</button></div>
      <div class="loan-search-more"${more ? "" : " hidden"}>${moreHtml()}
      </div>
    </div>
    <div class="names my-books loan-search-list"><ul></ul></div>`,
    { list: true, foot: `<button type="button" class="btn" data-go="loans">חזרה</button>${CLOSE}`, redraw },
  );
  drawFound();
}

async function showSearch() {
  const who = visitor!;
  Object.assign(filter, { text: "", state: "all", order: "new" });
  dates.clear();
  more = false;
  page("חיפוש בספרים שלי", waiting(3), {
    list: true,
    foot: `<button type="button" class="btn" data-go="loans">חזרה</button>${CLOSE}`,
  });
  const now = turn;
  const res = await askPast(who);
  if (!dialog.open || now !== turn || visitor?.id !== who.id) return;
  if (!res || res.error)
    return void page("חיפוש בספרים שלי", OFFLINE, {
      list: true,
      foot: `<button type="button" class="btn" data-go="loans">חזרה</button>${CLOSE}`,
    });
  pastLoans = res.rows;
  drawSearch(true);
}

/** After a book came back, or was hidden, here: the same search over what is true now */
async function refreshSearch() {
  const who = visitor!;
  const res = await askPast(who);
  myLoans = null; // the loans page asks again when it is opened
  if (!res || res.error || !searching() || visitor?.id !== who.id) return;
  pastLoans = res.rows;
  drawFound();
}

dialog.addEventListener("input", (ev) => {
  const field = ev.target as HTMLInputElement | HTMLSelectElement;
  if (!field.closest(".loan-search") || !(field.name in filter)) return;
  (filter as Record<string, string>)[field.name] = field.value;
  const toggle = dialog.querySelector('[data-go="more"]');
  if (toggle && field.name !== "text") toggle.textContent = moreLabel();
  drawFound();
});

interface MyMessage {
  id: number;
  body: string;
  everyone: boolean;
  /** the groups it came through; null when it was sent to this person by name */
  via: string | null;
  sent_at: string;
  read_at: string | null;
  /** from whoever runs the site, not from the librarian */
  operator?: boolean;
  signature?: string | null;
}
interface MyMessages {
  error?: string;
  rows: MyMessage[];
  /** messages this person took off the list; the librarian still sees them */
  hidden?: number;
}

const messageRow = (
  m: MyMessage,
) => `<li${m.read_at ? "" : ` class="is-new"`}>${m.read_at ? "" : `<i class="badge new">חדשה</i>`}
                <p>${e(m.body)}</p><small><b>${e(sentBy(!!m.operator, m.signature))}</b> · ${e(sentTo(m.everyone, m.via))} · ${e(hebrewDateTime(new Date(m.sent_at)))}</small>
                <span class="message-do"><button type="button" class="tidy" data-hide="message:${m.id}" aria-label="הסתרת ההודעה">הסתרה</button>
                <button type="button" class="tidy" data-drop-message="${m.id}" aria-label="מחיקת ההודעה">מחיקה</button></span></li>`;

function drawMessages(res: MyMessages, redraw: boolean) {
  myMessages = res;
  page(
    "הודעות",
    `<div class="names">${toInquiries()}${res.rows.length ? `<ul class="messages">${res.rows.map(messageRow).join("")}</ul>` : `<p class="muted">אין לך הודעות.</p>`}
      ${tidyLine("message", res.rows.length, res.hidden)}</div>`,
    { list: true, foot: BACK + CLOSE, redraw },
  );
}

/** Messages from the librarian and from whoever runs the site. Seeing them here is reading them. */
async function showMessages() {
  const who = visitor!;
  const res = await showMine("הודעות", myMessages, askMessages, drawMessages);
  const fresh = res?.rows.filter((m) => !m.read_at).map((m) => m.id) ?? [];
  if (!fresh.length) return;
  const args = { p_token: token(), p_person: who.id, p_ids: `{${fresh.join(",")}}` };
  if (!(await rpc("read_messages", args).catch(() => null))) return;
  if (visitor?.id === who.id) myMessages = null; // they are no longer new
  dispatchEvent(new Event("mine"));
}

/** From the messages to the inquiries, when something new waits there: answers used to come as messages. */
const toInquiries = () =>
  counts.replies
    ? `<button type="button" class="to-inquiries" data-go="inquiries">${newReplies(counts.replies)}<i class="badge new">${counts.replies}</i></button>`
    : "";

/** Off this person's list for good. The librarian sees that it was deleted. */
async function dropMessage(id: number, button: HTMLButtonElement) {
  const sure = await ask("למחוק את ההודעה?", {
    body: 'היא תימחק רק אצלך, ואי אפשר לשחזר אותה. כדי לשמור אותה בצד אפשר לבחור "הסתרה".',
    yes: "מחיקה",
    danger: true,
  });
  if (!sure) return;
  const who = visitor;
  if (!who) return;
  const now = turn;
  const args = { p_token: token(), p_person: who.id, p_id: id };
  const res = await rpc<{ error?: string }>("delete_my_message", args).catch(() => null);
  if (!dialog.open || now !== turn) return;
  if (!res || res.error) return void (button.textContent = !res ? "אין חיבור" : errorText(res.error));
  await foldAway(button.closest("li"));
  dispatchEvent(new Event("mine"));
  const fresh = await askMessages(who);
  if (fresh && !fresh.error && dialog.open && now === turn && visitor?.id === who.id) drawMessages(fresh, true);
}

async function giveBack(id: number, button: HTMLButtonElement) {
  const now = turn;
  const res = await rpc<{ error?: string }>("return_loans", { p_token: token(), p_ids: `{${id}}` }).catch(() => null);
  announce();
  dispatchEvent(new Event("mine"));
  if (searching()) {
    if (!res || res.error) button.textContent = !res ? "אין חיבור" : errorText(res.error!);
    return refreshSearch();
  }
  const loan = myLoans?.open.find((l) => l.id === id);
  if (!loan || !myLoans) return;
  let next = myLoans;
  if (res && !res.error) {
    next = {
      ...myLoans,
      open: myLoans.open.filter((l) => l !== loan),
      returned: [{ ...loan, returned_at: new Date().toISOString() }, ...myLoans.returned],
    };
    myLoans = next;
    if (now === turn) await foldAway(button.closest("li"));
  }
  if (!dialog.open || now !== turn) return;
  const problem = !res ? "אין חיבור כרגע. נסו שוב." : res.error ? errorText(res.error) : "";
  drawLoans(next, true, problem || "הספר הוחזר. תודה.", !!problem);
}

/** Takes books that came back, or messages, off this person's own lists, or brings them back. */
async function tidy(spec: string, hide: boolean, button: HTMLButtonElement) {
  const [kind, which] = spec.split(":") as ["loan" | "message", string | undefined];
  const who = visitor!;
  const now = turn;
  const all = !which || which === "all";
  const args = { p_token: token(), p_person: who.id, p_kind: kind, p_ids: all ? null : `{${which}}`, p_hide: hide };
  const res = await rpc<{ error?: string; count?: number }>("hide_mine", args).catch(() => null);
  if (!res || res.error) {
    if (now === turn && dialog.open) button.textContent = !res ? "אין חיבור" : errorText(res.error!);
    return;
  }
  if (hide && !all && now === turn) await foldAway(button.closest("li"));
  if (searching()) return refreshSearch();
  if (kind === "message") dispatchEvent(new Event("mine")); // a hidden new message is no longer waiting
  const fresh = await (kind === "loan" ? askLoans(who) : askMessages(who));
  if (!fresh || fresh.error || !dialog.open || now !== turn || visitor?.id !== who.id) return;
  if (kind === "loan") drawLoans(fresh as MyLoans, true);
  else drawMessages(fresh as MyMessages, true);
}

/** Off this person's own list for good: one book that came back, or all of them. The librarian still sees the loans. */
async function dropLoan(which: string, button: HTMLButtonElement) {
  const all = which === "all";
  const sure = await ask(all ? "למחוק את כל הספרים שהוחזרו?" : "למחוק את הספר מהרשימה שלך?", {
    body: `${all ? "הם יימחקו מהרשימה שלך, גם מה שהסתרת" : "הוא יימחק רק מהרשימה שלך"}, ואי אפשר לשחזר. הספרן ימשיך לראות את ההשאלות.`,
    yes: all ? "מחיקת כולם" : "מחיקה",
    danger: true,
  });
  const who = visitor;
  if (!sure || !who) return;
  const now = turn;
  const args = { p_token: token(), p_person: who.id, p_ids: all ? null : `{${which}}` };
  const res = await rpc<{ error?: string }>("delete_my_loans", args).catch(() => null);
  if (!dialog.open || now !== turn) return;
  if (!res || res.error) return void (button.textContent = !res ? "אין חיבור" : errorText(res.error));
  if (!all) await foldAway(button.closest("li"));
  if (searching()) return refreshSearch();
  const fresh = await askLoans(who);
  if (fresh && !fresh.error && dialog.open && now === turn && visitor?.id === who.id) drawLoans(fresh, true);
}

/** Everything under this name goes back at once, after asking. */
async function giveAllBack() {
  const loans = myLoans?.open ?? [];
  if (!loans.length) return;
  const sure = await ask(`להחזיר את כל ${loans.length} הספרים?`, {
    body: "כל הספרים שמושאלים עכשיו על שמך יסומנו כמוחזרים.",
    yes: "החזרת כולם",
  });
  if (!sure) return;
  const now = turn;
  const ids = loans.map((l) => l.id);
  const res = await rpc<{ error?: string }>("return_loans", { p_token: token(), p_ids: `{${ids.join(",")}}` }).catch(
    () => null,
  );
  announce();
  dispatchEvent(new Event("mine"));
  if (!dialog.open || now !== turn) return;
  const problem = !res ? "אין חיבור כרגע. נסו שוב." : res.error ? errorText(res.error) : "";
  if (problem) return drawLoans(myLoans!, true, problem, true);
  const fresh = await askLoans(visitor!);
  if (!dialog.open || now !== turn) return;
  drawLoans(fresh && !fresh.error ? fresh : myLoans!, true, "כל הספרים הוחזרו. תודה.");
}

const ICONS = {
  loans: `<path d="M4 5h4v15H4zM9.5 5h4v15h-4zM15.6 5.9l3.8-1 3.5 14.3-3.8 1z" />`,
  messages: `<path d="M4 5h16a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 17h-8.5L7 20.5V17H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 5ZM7 9.3h10M7 12.8h6" />`,
  inquiries: `<path d="M4 20l1-4.5L16.5 4a1.8 1.8 0 0 1 2.6 0l.9.9a1.8 1.8 0 0 1 0 2.6L8.5 19 4 20ZM14.5 6l3.5 3.5" />`,
  about: `<circle cx="12" cy="12" r="8.5" /><path d="M12 11v5.5M12 7.6v.2" />`,
  names: `<circle cx="9" cy="8.5" r="3.5" /><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M17 8h5m0 0-2-2m2 2-2 2" />`,
  out: `<path d="M10 4H5.5A1.5 1.5 0 0 0 4 5.5v13A1.5 1.5 0 0 0 5.5 20H10M9 12h11m0 0-4-4m4 4-4 4" />`,
};

function menuHtml(): string {
  const { out, late, unread, replies } = counts;
  const row = (go: keyof typeof ICONS, label: string, badge = "") =>
    `<button type="button" data-go="${go}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[go]}</svg><span>${label}</span>${badge}</button>`;
  const books = late ? `<i class="badge late">${lateBooks(late)}</i>` : out ? `<i class="badge">${out}</i>` : "";
  return [
    row("loans", "הספרים שלי", books),
    row("messages", "הודעות", unread ? `<i class="badge new">${newMessages(unread)}</i>` : ""),
    row(
      "inquiries",
      "הפניות שלי",
      replies ? `<i class="badge new">${replies === 1 ? "עדכון חדש" : `${replies} עדכונים`}</i>` : "",
    ),
    row("about", "אודות"),
    row("names", "החלפת משתמש"),
    row("out", "יציאה"),
  ].join("");
}

function showVisitor(back = false) {
  page(
    `שלום, ${e(visitor!.name)}`,
    `${visitor!.kiosk ? `<p class="muted">במחשב הזה השם נמחק אחרי 3 דקות בלי שימוש.</p>` : ""}
    <div class="menu">${menuHtml()}</div>`,
    { foot: LIBRARIAN + CLOSE, back },
  );
  prepareMine();
}

// ------------------------------------------------------------------ about, and writing to the librarian

let aboutText: string | null = null;

/** `inside`: from the visitor's menu, with a way back to it. */
async function showAbout(inside = false) {
  const write = `<button type="button" class="btn primary" data-go="inquiry">פנייה לספרן</button>`;
  const draw = (text: string, redraw: boolean) =>
    page("אודות", `<div class="names about">${markup(text)}</div>`, {
      list: true,
      foot: write + (inside ? BACK : "") + CLOSE,
      redraw,
    });
  draw(aboutText ?? DEFAULT_ABOUT, false);
  const now = turn;
  const res = await rpc<{ text: string | null }>("about", {}).catch(() => null);
  if (!res) return;
  const text = res.text ?? DEFAULT_ABOUT;
  const same = text === (aboutText ?? DEFAULT_ABOUT);
  aboutText = text;
  if (!same && dialog.open && now === turn) draw(text, true);
}

interface MyInquiries {
  error?: string;
  rows: MyInquiry[];
}
const askInquiries = (who: Visitor) =>
  rpc<MyInquiries>("my_inquiries", { p_token: token(), p_person: who.id }).catch(() => null);

const WRITE = `<button type="button" class="btn primary" data-go="inquiry">פנייה חדשה</button>`;

function drawInquiries(res: MyInquiries, redraw: boolean, problem = "") {
  myInquiries = res;
  page(
    "הפניות שלי",
    `<div class="names">${problem ? `<p class="failed" role="alert">${problem}</p>` : ""}${
      res.rows.length
        ? `<ul class="messages my-inquiries">${res.rows.map(inquiryRow).join("")}</ul>`
        : `<p class="muted">אין לך פניות. אפשר לכתוב לספרן על ספרים ועל הספרייה, או למפעיל האתר על תקלות והצעות.</p>`
    }</div>`,
    { list: true, foot: WRITE + BACK + CLOSE, redraw },
  );
}

/** What this person asked, with the answers. Seeing them here is reading them. */
async function showInquiries() {
  const who = visitor!;
  const res = await showMine("הפניות שלי", myInquiries, askInquiries, drawInquiries);
  const answers = res?.rows.flatMap((q) => q.answers.filter((a) => !a.read_at).map((a) => a.id)) ?? [];
  const gone = res?.rows.filter((q) => q.news).map((q) => q.id) ?? [];
  if (!answers.length && !gone.length) return;
  const args = {
    p_token: token(),
    p_person: who.id,
    p_answers: `{${answers.join(",")}}`,
    p_ids: `{${gone.join(",")}}`,
  };
  if (!(await rpc("read_inquiries", args).catch(() => null))) return;
  if (visitor?.id === who.id) myInquiries = null; // nothing in them is new any more
  dispatchEvent(new Event("mine"));
}

/** Takes back an inquiry that still waits, or deletes one that was dealt with from this person's list. */
async function dropInquiry(id: number, waits: boolean) {
  const sure = waits
    ? await ask("לבטל את הפנייה?", {
        body: "היא תימחק, ולא יטפלו בה. אי אפשר לשחזר אותה.",
        yes: "ביטול הפנייה",
        danger: true,
      })
    : await ask("למחוק את הפנייה?", {
        body: "היא תימחק מהרשימה שלך עם התשובות שלה, ואי אפשר לשחזר אותה.",
        yes: "מחיקה",
        danger: true,
      });
  const who = visitor;
  if (!sure || !who) return;
  const now = turn;
  const args = { p_token: token(), p_person: who.id, p_id: id, p_cancel: waits };
  const res = await rpc<{ error?: string }>("delete_my_inquiry", args).catch(() => ({ error: "offline" }));
  if (!dialog.open || now !== turn) return;
  if (!res.error) await foldAway(dialog.querySelector(`[data-drop-inquiry="${id}"]`)?.closest("li"));
  dispatchEvent(new Event("mine"));
  const fresh = res.error === "offline" ? null : await askInquiries(who);
  if (!dialog.open || now !== turn || visitor?.id !== who.id) return;
  const problem = res.error ? errorText(res.error) : "";
  const list = fresh && !fresh.error ? fresh : myInquiries;
  if (list) drawInquiries(list, true, problem);
}

/** What is being written, kept while the window is closed; it belongs to one person. */
interface Draft {
  person: number;
  desk: DeskName | "";
  topic: Topic | "";
  body: string;
}
const newDraft = (person = 0): Draft => ({ person, desk: "", topic: "", body: "" });
let draft = newDraft();

/** Sent with an inquiry about the site, and shown in the form */
const device = () => describeDevice(navigator.userAgent, innerWidth, innerHeight, location.search, !!visitor?.kiosk);

const radios = (kind: "desk" | "topic", label: string, items: [string, string][], chosen: string) =>
  `<div class="topics" role="radiogroup" aria-label="${label}">${items
    .map(
      ([key, text]) =>
        `<button type="button" role="radio" data-${kind}="${key}" aria-checked="${key === chosen}">${text}</button>`,
    )
    .join("")}</div>`;

/** The part of the form that follows from whom it goes to */
function deskHtml(): string {
  if (!draft.desk) return "";
  const { topics, who } = DESKS[draft.desk];
  return `${radios(
    "topic",
    "נושא הפנייה",
    topics.map((t) => [t, TOPICS[t]]),
    draft.topic,
  )}
    <label>הפנייה<textarea rows="5" maxlength="2000">${e(draft.body)}</textarea></label>
    ${draft.desk === "site" ? `<p class="muted device">יצורפו לפנייה: ${e(device())}</p>` : ""}
    <p class="muted">הפנייה תישלח אל ${who} על שם ${e(visitor!.name)}, והתשובה תופיע ב"הפניות שלי". גם אחרים יכולים לראות אותן, אז אל תכתבו דברים פרטיים.</p>`;
}

function showInquiry() {
  const who = visitor!;
  if (draft.person !== who.id) draft = newDraft(who.id);
  page(
    "פנייה חדשה",
    `<form class="inquiry" novalidate>
      <p>במה מדובר?</p>
      ${radios(
        "desk",
        "במה מדובר",
        Object.entries(DESKS).map(([key, d]) => [key, d.about]),
        draft.desk,
      )}
      <div class="inquiry-rest">${deskHtml()}</div>
      <p class="access-error" role="alert"></p>
      <button type="submit" class="btn primary">שליחה</button>
    </form>`,
    { foot: `<button type="button" class="btn" data-go="inquiries">הפניות שלי</button>${CLOSE}` },
  );
}

/** A tap on whom it goes to, or on what it is about */
function chooseInForm(target: HTMLElement) {
  const { desk, topic } = target.dataset;
  if (desk && desk !== draft.desk) {
    draft.desk = desk as DeskName;
    if (draft.topic !== "other") draft.topic = "";
    dialog.querySelector(".inquiry-rest")!.innerHTML = deskHtml();
  }
  if (topic) draft.topic = topic as Topic;
  for (const b of target.parentElement!.querySelectorAll("[role=radio]"))
    b.setAttribute("aria-checked", String(b === target));
  dialog.querySelector(".inquiry [role=alert]")!.textContent = "";
}

/** Writing needs a name: whoever has none chooses one first, and comes back here. */
async function writeInquiry() {
  if (!currentVisitor() && !(await askWho())) return;
  openWindow(showInquiry);
}

async function sendInquiry(form: HTMLFormElement) {
  const error = form.querySelector<HTMLElement>("[role=alert]")!;
  const body = draft.body.trim();
  error.textContent = !draft.desk ? "בחרו במה מדובר." : !draft.topic ? "בחרו נושא." : !body ? "כתבו את הפנייה." : "";
  if (error.textContent) return;
  const now = turn;
  const site = draft.desk === "site";
  const args = {
    p_token: token(),
    p_person: draft.person,
    p_topic: draft.topic,
    p_body: body,
    p_site: site,
    p_info: site ? device() : "",
  };
  const res = await rpc<{ error?: string }>("send_inquiry", args).catch(() => ({ error: "offline" }));
  if (res.error === "unauthorized" || res.error === "no_person") {
    // The code was changed, or the name is gone: choose again, and what was written stays
    const kept = draft;
    if (!(await askWho())) return;
    draft = { ...kept, person: visitor!.id };
    return openWindow(showInquiry);
  }
  if (!res.error) {
    draft = newDraft();
    myInquiries = null;
  }
  if (!dialog.open || now !== turn) return;
  if (res.error) return void (error.textContent = errorText(res.error));
  page("הפנייה נשלחה", `<p>תודה! ${whoIn(site)} יקבל אותה, והתשובה תופיע ב"הפניות שלי".</p>`, {
    foot: `<button type="button" class="btn" data-go="inquiries">הפניות שלי</button>${CLOSE}`,
  });
}

dialog.addEventListener("submit", (ev) => {
  const form = (ev.target as HTMLElement).closest<HTMLFormElement>("form.inquiry");
  if (!form) return;
  ev.preventDefault();
  void working(ev.submitter, () => sendInquiry(form));
});
dialog.addEventListener("input", (ev) => {
  const field = ev.target as HTMLTextAreaElement;
  if (!field.closest(".inquiry")) return;
  draft.body = field.value;
  field.closest("form")!.querySelector("[role=alert]")!.textContent = "";
});

/** A link in the text that opens a part of the site. All but signing in need a name first. */
async function toPlace(place: PlaceName) {
  if (place === "signin") return open();
  if (place === "inquiry") return writeInquiry();
  if (!currentVisitor() && !(await askWho())) return;
  openWindow({ loans: showLoans, messages: showMessages, inquiries: showInquiries }[place]);
}

export function openAbout() {
  openWindow(() => void showAbout());
}

/** The lists are one click away: have them ready. */
export function prepareMine() {
  const who = visitor;
  if (!who) return;
  const ready = <T extends { error?: string }>(res: T | null) =>
    res && !res.error && visitor?.id === who.id ? res : null;
  void askLoans(who).then((res) => (myLoans = ready(res) ?? myLoans));
  void askMessages(who).then((res) => (myMessages = ready(res) ?? myMessages));
  void askInquiries(who).then((res) => (myInquiries = ready(res) ?? myInquiries));
}

function open() {
  recall(); // another tab may have changed it
  openWindow(visitor ? showVisitor : chooseName);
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
  openWindow(showLoans);
}

export function openMyMessages() {
  if (!currentVisitor()) return;
  openWindow(showMessages);
}

/** Opens the window for choosing a name. Null when it was closed without one. */
export function askWho(): Promise<Visitor | null> {
  const before = visitor;
  keep(null);
  openWindow(chooseName);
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
  const group = (ev.target as HTMLElement).closest("summary")?.parentElement as HTMLDetailsElement | undefined;
  if (group) {
    ev.preventDefault();
    return fold(group);
  }
  const target = (ev.target as HTMLElement).closest<HTMLElement>(
    "[data-go], [data-name], [data-return], [data-return-all], [data-hide], [data-unhide], [data-loan-book], [data-state], [data-desk], [data-topic], [data-place], [data-drop-loan], [data-drop-message], [data-drop-inquiry]",
  );
  if (!target) return;
  const {
    return: back,
    loanBook,
    hide,
    unhide,
    state,
    desk,
    topic,
    place,
    dropLoan: loan,
    dropMessage: message,
    dropInquiry: inquiry,
  } = target.dataset;
  if (place) return void toPlace(place as PlaceName);
  if (desk || topic) return chooseInForm(target);
  if (loan) return void working(target, () => dropLoan(loan, target as HTMLButtonElement));
  if (message) return void working(target, () => dropMessage(Number(message), target as HTMLButtonElement));
  if (inquiry) return void working(target, () => dropInquiry(Number(inquiry), target.hasAttribute("data-waits")));
  if (state) {
    filter.state = state as LoanState;
    return drawFound();
  }
  if (back) return void working(target, () => giveBack(Number(back), target as HTMLButtonElement));
  if (target.hasAttribute("data-return-all")) return void working(target, giveAllBack);
  if (hide || unhide) return void working(target, () => tidy((hide ?? unhide)!, !!hide, target as HTMLButtonElement));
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
  else if (go === "find") void showSearch();
  else if (go === "about") void showAbout(true);
  else if (go === "inquiry") void writeInquiry();
  else if (go === "inquiries") void showInquiries();
  else if (go === "more") {
    more = !more;
    target.setAttribute("aria-expanded", String(more));
    dialog.querySelector<HTMLElement>(".loan-search-more")!.hidden = !more;
  } else if (go === "messages") void showMessages();
  else if (go === "me") showVisitor(true);
  else if (go === "back") open();
  else if (go === "librarian") toLibrarian();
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
  if (!token()) void askLocked();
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
