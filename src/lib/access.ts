// Who is using this device. The library code and the mapping code are entered once per device and kept;
// the librarian password lasts for the open tab only, so a shared computer does not stay a librarian's.
// The server checks the token on every action: nothing here is a lock by itself.

import { STORE } from "../config";
import { calm, working } from "./ask";
import { rpc } from "./rest";

export type Role = "library" | "librarian" | "mapping";

const KEY = `${STORE}.access`;
const memory = new Map<Role, string>(); // when storage is blocked
const area = (role: Role) => (role === "librarian" ? sessionStorage : localStorage);
/** Beside the librarian's token: whoever signed in runs the site, see supabase/migrations/*_operator.sql */
const OPERATOR = `${KEY}.operator`;
let operator = false; // when storage is blocked
export function isOperator(): boolean {
  try {
    return sessionStorage.getItem(OPERATOR) === "1" || operator;
  } catch {
    return operator;
  }
}
function keepOperator(on: boolean) {
  operator = on;
  try {
    if (on) sessionStorage.setItem(OPERATOR, "1");
    else sessionStorage.removeItem(OPERATOR);
  } catch {
    // stays in memory until the page closes
  }
}

/** The library's key stays as it was, so devices that entered the code before stay in */
const keyOf = (role: Role) => (role === "mapping" ? `${KEY}.mapping` : KEY);

function read(role: Role): string | null {
  try {
    return area(role).getItem(keyOf(role)) ?? memory.get(role) ?? null;
  } catch {
    return memory.get(role) ?? null;
  }
}

export function keepToken(role: Role, value: string | null) {
  if (value) memory.set(role, value);
  else memory.delete(role);
  if (role === "librarian") keepOperator(false); // until signIn says otherwise
  try {
    if (value) area(role).setItem(keyOf(role), value);
    else area(role).removeItem(keyOf(role));
  } catch {
    // stays in memory until the page closes
  }
}

export const token = (role?: Role) => (role ? read(role) : (read("librarian") ?? read("library")));

const ERRORS: Record<string, string> = {
  offline: "אין חיבור כרגע. בדקו את הרשת ונסו שוב.",
  wrong_code: "הקוד שגוי. נסו שוב.",
  too_many: "יותר מדי ניסיונות. נסו שוב בעוד רבע שעה.",
  not_set: "הקוד עדיין לא הוגדר. פנו לספרן.",
  bad_code: "הקוד קצר מדי: לפחות 4 תווים לקוד הספרייה ולקוד המיפוי, ו-6 לסיסמת הספרן ולסיסמת המפעיל.",
  other_code: "אי אפשר לבחור את הסיסמה הזאת. בחרו סיסמה אחרת.",
  librarian_only: "רק הספרן יכול לעשות את זה.",
  bad_request: "הפרטים אינם תקינים. בדקו אותם ונסו שוב.",
  incomplete: "הקובץ לא נשלח במלואו. נסו שוב.",
  stale: "המדורים השתנו בינתיים ממקום אחר. הרשימה נטענה מחדש, בצעו את השינוי שוב.",
  stale_books: "חלק מהספרים השתנו בינתיים ממקום אחר. הציגו את התצוגה המקדימה שוב.",
  stale_book: "הספר השתנה בינתיים ממקום אחר. סגרו את הטופס ופתחו אותו שוב.",
  no_person: "השם הזה כבר לא ברשימה. בחרו שם מחדש.",
  bad_vol: "מספר הכרך לא מתאים לספר הזה.",
  already_yours: "הספר הזה כבר רשום אצלכם.",
  stale_person: "הרשימה השתנתה בינתיים ממקום אחר. נסו שוב.",
  removed: "השורה נמחקה מהיומן, ואי אפשר לבטל את הפעולה.",
  too_many_inquiries: "נשלחו היום כבר 10 פניות על שמך. אפשר לכתוב שוב מחר.",
  inquiry_changed: "הפנייה התעדכנה בינתיים.",
  inquiry_cancelled: "מי שכתב את הפנייה ביטל אותה בינתיים.",
  person_gone: "מי שכתב את הפנייה כבר לא ברשימה, ואי אפשר לענות לו. אפשר לסמן שהיא טופלה.",
  stale_loans: "ההשאלות השתנו בינתיים ממקום אחר. הרשימה נטענה מחדש, נסו שוב.",
  bad_host: "אי אפשר לכרוך את הספר הזה בספר שנבחר.",
  bad_rows: "יש בקובץ נתונים לא תקינים, ולכן שום דבר לא יובא.",
  not_found: "הפריט כבר לא קיים.",
  already_undone: "הפעולה כבר בוטלה.",
  newer_change: "יש שינוי חדש יותר באותם נתונים. בטלו אותו קודם.",
};
export const errorText = (code?: string) => ERRORS[code ?? ""] ?? "הפעולה נכשלה. נסו שוב.";

export interface Who {
  role: Role | null;
  /** the librarian opened the mapping: no code needed to map */
  open?: boolean;
  kiosk?: boolean;
  /** a library computer that shows the map from above only */
  flat?: boolean;
  label?: string;
}

/** Asks the server who holds the stored token, and forgets a token it no longer knows. */
export async function whoIs(role: Role): Promise<Who> {
  const t = read(role);
  if (!t) return { role: null };
  const who = await rpc<Who>("whoami", { p_token: t });
  if (!who.role) keepToken(role, null);
  return who;
}

/** Whether this device may map without being asked for the mapping code. */
export async function hasAccess(): Promise<boolean> {
  const who = await Promise.all([whoIs("librarian"), whoIs("mapping")]);
  if (who.some((w) => w.role)) return true;
  return !!(await rpc<Who>("whoami", { p_token: null })).open;
}

/** The token to map with: the librarian's, or the mapping code's */
export const mappingToken = () => read("librarian") ?? read("mapping");

export function forgetAccess() {
  keepToken("librarian", null);
  keepToken("mapping", null);
}

const deviceLabel = () => (/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? "טלפון" : "מחשב");

/** Signs in and keeps the token. Returns the code of what went wrong, or null. */
export async function signIn(role: Role, code: string): Promise<string | null> {
  try {
    const res = await rpc<{ error?: string; token?: string; operator?: boolean }>("sign_in", {
      p_kind: role,
      p_code: code,
      p_label: deviceLabel(),
    });
    if (!res.token) return res.error ?? "failed";
    keepToken(role, res.token);
    if (role === "librarian") keepOperator(!!res.operator);
    return null;
  } catch {
    return "offline";
  }
}

/** The on-screen keyboard covers part of the window: what asks for a code stands in the middle of the rest. */
function followKeyboard() {
  const view = window.visualViewport;
  if (!view) return;
  view.onresize = () => {
    const covered = Math.max(0, innerHeight - view.height * view.scale);
    document.documentElement.style.setProperty("--covered", `${covered}px`);
  };
}

/** A wrong code or number: the field turns red and shakes. */
export function refuse(input: HTMLInputElement) {
  input.setAttribute("aria-invalid", "true");
  input.focus();
  input.select();
  if (calm()) return;
  const translate = [0, -9, 8, -6, 4, -2, 0].map((x) => `${x}px`);
  input.animate({ translate }, { duration: 420, easing: "ease-out" });
}

/** Wires a code form: one field and one button. A wrong code needs no words; anything else says what happened. */
export function codeForm(form: HTMLFormElement, role: Role, done: () => void) {
  const input = form.querySelector("input")!;
  const button = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const error = form.querySelector<HTMLElement>("[role=alert]")!;
  form.noValidate = true; // an empty field is refused like a wrong code
  input.inputMode = "numeric"; // phones open the number pad
  let wrong = 0;
  followKeyboard();
  input.addEventListener("input", () => {
    input.removeAttribute("aria-invalid");
    error.textContent = "";
  });
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (!input.value.trim()) return refuse(input);
    void working(button, async () => {
      const problem = await signIn(role, input.value);
      error.classList.toggle("sr-only", problem === "wrong_code");
      error.textContent = problem ? errorText(problem) : "";
      if (problem === "offline") return input.select();
      // A code may also have letters, which the number pad cannot type
      if (problem === "wrong_code" && ++wrong === 2) input.inputMode = "text";
      if (problem) return refuse(input);
      input.value = "";
      done();
    });
  });
}

/** The library's mark, as in the catalog's header, above every form that asks for a code. */
export const MARK = `<span class="code-mark" aria-hidden="true"><svg class="brand-mark" viewBox="0 0 32 32">
    <rect x="5" y="6" width="5" height="20" rx="1.2" />
    <rect x="11.5" y="9" width="4.5" height="17" rx="1.2" />
    <rect x="17.5" y="5.5" width="4" height="20.5" rx="1.2" transform="rotate(-12 19.5 16)" />
    <path d="M4 27.5h24" />
  </svg></span>`;

/** Covers the page until the mapping code is entered. */
export function askForCode(): Promise<void> {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "access";
    dialog.setAttribute("aria-labelledby", "accessTitle");
    dialog.innerHTML = `<form class="code-form">
        ${MARK}
        <h2 id="accessTitle">כניסה למיפוי</h2>
        <p class="muted">המיפוי נעול. מזינים את קוד המיפוי פעם אחת בכל מכשיר.</p>
        <label><span class="sr-only">קוד המיפוי</span><input type="password" autocomplete="current-password" dir="ltr" placeholder="קוד המיפוי" required /></label>
        <p class="access-error" role="alert"></p>
        <button type="submit" class="btn primary">כניסה</button>
        <a class="link" href="./">חזרה לקטלוג</a>
      </form>`;
    dialog.addEventListener("cancel", (ev) => ev.preventDefault());
    document.body.append(dialog);
    codeForm(dialog.querySelector("form")!, "mapping", () => {
      dialog.remove();
      resolve();
    });
    dialog.showModal();
  });
}
