// Who is using this device. The library code is entered once per device and kept; the librarian
// password lasts for the open tab only, so a shared computer does not stay a librarian's.
// The server checks the token on every action: nothing here is a lock by itself.

import { STORE } from "../config";
import { working } from "./ask";
import { rpc } from "./rest";

export type Role = "library" | "librarian";

const KEY = `${STORE}.access`;
const memory = new Map<Role, string>(); // when storage is blocked
const area = (role: Role) => (role === "librarian" ? sessionStorage : localStorage);

function read(role: Role): string | null {
  try {
    return area(role).getItem(KEY) ?? memory.get(role) ?? null;
  } catch {
    return memory.get(role) ?? null;
  }
}

export function keepToken(role: Role, value: string | null) {
  if (value) memory.set(role, value);
  else memory.delete(role);
  try {
    if (value) area(role).setItem(KEY, value);
    else area(role).removeItem(KEY);
  } catch {
    // stays in memory until the page closes
  }
}

export const token = (role?: Role) => (role ? read(role) : (read("librarian") ?? read("library")));

const ERRORS: Record<string, string> = {
  wrong_code: "הקוד שגוי. נסו שוב.",
  too_many: "יותר מדי ניסיונות. נסו שוב בעוד רבע שעה.",
  not_set: "הקוד עדיין לא הוגדר. פנו לספרן.",
  bad_code: "הקוד קצר מדי: לפחות 4 תווים לקוד הספרייה ו-6 לסיסמת הספרן.",
  bad_request: "הפרטים אינם תקינים. בדקו אותם ונסו שוב.",
  incomplete: "הקובץ לא נשלח במלואו. נסו שוב.",
  stale: "המדורים השתנו בינתיים ממקום אחר. הרשימה נטענה מחדש, בצעו את השינוי שוב.",
  stale_books: "חלק מהספרים השתנו בינתיים ממקום אחר. הציגו את התצוגה המקדימה שוב.",
  stale_book: "הספר השתנה בינתיים ממקום אחר. סגרו את הטופס ופתחו אותו שוב.",
  no_person: "השם הזה כבר לא ברשימה. בחרו שם מחדש.",
  bad_vol: "מספר הכרך לא מתאים לספר הזה.",
  already_yours: "הספר הזה כבר רשום אצלכם.",
  stale_person: "הרשימה השתנתה בינתיים ממקום אחר. נסו שוב.",
  bad_host: "אי אפשר לכרוך את הספר הזה בספר שנבחר.",
  bad_rows: "יש בקובץ נתונים לא תקינים, ולכן שום דבר לא יובא.",
  not_found: "הפריט כבר לא קיים.",
  already_undone: "הפעולה כבר בוטלה.",
  newer_change: "יש שינוי חדש יותר באותם נתונים. בטלו אותו קודם.",
};
export const errorText = (code?: string) => ERRORS[code ?? ""] ?? "הפעולה נכשלה. נסו שוב.";

export interface Who {
  role: Role | null;
  /** the librarian opened the library: no code needed */
  open?: boolean;
  kiosk?: boolean;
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

/** Whether this device may act without being asked for the library code. */
export async function hasAccess(): Promise<boolean> {
  const who = await Promise.all([whoIs("librarian"), whoIs("library")]);
  if (who.some((w) => w.role)) return true;
  return !!(await rpc<Who>("whoami", { p_token: null })).open;
}

export function forgetAccess() {
  keepToken("librarian", null);
  keepToken("library", null);
}

const deviceLabel = () => (/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? "טלפון" : "מחשב");

/** Signs in and keeps the token. Returns what went wrong, or null. */
export async function signIn(role: Role, code: string): Promise<string | null> {
  try {
    const res = await rpc<{ error?: string; token?: string }>("sign_in", {
      p_kind: role,
      p_code: code,
      p_label: deviceLabel(),
    });
    if (!res.token) return errorText(res.error);
    keepToken(role, res.token);
    return null;
  } catch {
    return "אין חיבור כרגע. בדקו את הרשת ונסו שוב.";
  }
}

/** Wires a code form: one field, one button, one line for errors. */
export function codeForm(form: HTMLFormElement, role: Role, done: () => void) {
  const input = form.querySelector("input")!;
  const button = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const error = form.querySelector<HTMLElement>("[role=alert]")!;
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (!input.value.trim()) return;
    void working(button, async () => {
      const problem = await signIn(role, input.value);
      error.textContent = problem ?? "";
      if (problem) return input.select();
      input.value = "";
      done();
    });
  });
}

/** Covers the page until the library code is entered. */
export function askForCode(): Promise<void> {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "access";
    dialog.setAttribute("aria-labelledby", "accessTitle");
    dialog.innerHTML = `<form>
        <h2 id="accessTitle">כניסה לספרייה</h2>
        <p class="muted">הזינו את קוד הספרייה. במכשיר הזה לא תצטרכו להזין אותו שוב.</p>
        <label>קוד הספרייה<input type="password" autocomplete="current-password" dir="ltr" required /></label>
        <p class="access-error" role="alert"></p>
        <button type="submit" class="btn primary">כניסה</button>
        <a class="link" href="./">חזרה לקטלוג</a>
      </form>`;
    dialog.addEventListener("cancel", (ev) => ev.preventDefault());
    document.body.append(dialog);
    codeForm(dialog.querySelector("form")!, "library", () => {
      dialog.remove();
      resolve();
    });
    dialog.showModal();
  });
}
