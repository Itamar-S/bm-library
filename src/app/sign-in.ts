// One window for everyone who signs in: a person chooses their name, the librarian enters a password.
// Names are shown only after the library code, once per device. On a library computer the name is
// forgotten after a few idle minutes, so the next person does not act under it.

import { STORE } from "../config";
import { codeForm, keepToken, token, whoIs, type Role } from "../lib/access";
import { byGroup, findPeople, fullName, groupLabel, listName, type Person } from "../lib/people";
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

const expired = (v: Visitor) => v.kiosk && Date.now() - v.seen > IDLE;

function keep(next: Visitor | null) {
  visitor = next;
  try {
    if (next) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
  } catch {
    // stays until the page closes
  }
  showButton();
}

function recall() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Visitor | null;
    visitor = saved && !expired(saved) ? saved : null;
    if (saved && !visitor) localStorage.removeItem(KEY);
  } catch {
    // keep what this page knows
  }
  showButton();
}

function showButton() {
  button.textContent = visitor?.name ?? (token("librarian") ? "ספרן" : "כניסה");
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
    own ? "כניסת ספרן" : "כניסה",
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
  page("כניסה", `<p class="muted">טוען את השמות…</p><div class="sign-in-foot">${CLOSE}</div>`);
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
      "כניסה",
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
    page("כניסה", `<p>רשימת השמות עוד לא הוזנה. פנו לספרן.</p><div class="sign-in-foot">${LIBRARIAN}${CLOSE}</div>`);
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

function showVisitor() {
  page(
    `שלום, ${e(visitor!.name)}`,
    `${visitor!.kiosk ? `<p class="muted">במחשב הזה השם נמחק אחרי 3 דקות בלי שימוש.</p>` : ""}
    <button type="button" class="btn primary" data-go="names">החלפת שם</button>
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

dialog.addEventListener("click", (ev) => {
  const target = (ev.target as HTMLElement).closest<HTMLElement>("[data-go], [data-name]");
  if (!target) return;
  const person = people.find((p) => p.id === Number(target.dataset.name));
  if (person) {
    keep({ id: person.id, name: fullName(person), kiosk, seen: Date.now() });
    return dialog.close();
  }
  const go = target.dataset.go;
  if (go === "names") void chooseName();
  else if (go === "librarian") void toLibrarian();
  else {
    if (go === "out") keep(null);
    dialog.close();
  }
});

export function initSignIn(target: HTMLButtonElement) {
  button = target;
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
