// The log: what was done, by whom and when, with undoing it. It can be searched by date, by kind and by words;
// the search runs in the database, so it covers all of it and not only what is on the screen.

import { ask, waitingRows, working } from "../lib/ask";
import { DateRange } from "../lib/date-range";
import { hebrewDateTime } from "../lib/hebrew-date";
import { whoIn } from "../lib/inquiries";
import { groupLabel } from "../lib/people";
import { compressNumbers, escapeHtml as e, plainText } from "../lib/text";
import { fieldNames } from "./books";
import type { Desk } from "./catalog";
import { currentPart, fill, setStatus } from "./parts";

export interface Entry {
  id: number;
  at: string;
  role: string;
  /** done by whoever runs the site, not by the librarian */
  operator?: boolean;
  device: string;
  action: string;
  detail: {
    column?: string;
    kind?: string;
    label?: string;
    action?: string;
    file?: string;
    added?: number;
    changed?: number;
    note?: string;
    code?: string | null;
    title?: string;
    fields?: string[];
    bound?: number;
    name?: string;
    group?: string | null;
    from?: string;
    to?: string;
    target?: string;
    text?: string;
    count?: number;
    word?: string;
    on?: boolean;
    vols?: number[];
    days?: number | null;
    max?: number | null;
    removed?: number;
    kept?: number;
    site?: boolean;
  };
  undone_at: string | null;
}
const LOG_PAGE = 50; // entries per answer
const LOG_FIRST = 10;
const LOG_STEP = 20;
/** Actions that can be undone, and what the question calls them. */
export const UNDOABLE: Record<string, string> = {
  save_shelves: "את המיפוי הזה",
  import_books: "את הייבוא הזה",
  save_sections: "את השינוי הזה",
  add_book: "את הוספת הספר",
  edit_book: "את עריכת הספר",
  remove_book: "את הסרת הספר",
  move_books: "את העברת המספרים",
  borrow: "את ההשאלה",
  return: "את ההחזרה",
  return_all: "את ההחזרה הזאת",
  shelf_config: "את השינוי במספר המדפים",
  edit_loan: "את התיקון",
  remove_loan: "את המחיקה",
  mark_english: "את הסימון הזה",
  make_referrals: "את הפיכת הרשומות להפניות",
  save_referral: "את שמירת ההפניה",
  remove_referral: "את הסרת ההפניה",
  send_message: "את שליחת ההודעה",
  remove_message: "את מחיקת ההודעה",
  import_people: "את ייבוא האנשים",
  add_person: "את ההוספה",
  edit_person: "את העריכה",
  remove_person: "את ההסרה",
  add_group: "את הוספת הקבוצה",
  rename_group: "את שינוי השם",
  merge_groups: "את איחוד הקבוצות",
  remove_group: "את הסרת הקבוצה",
  group_unlimited: "את השינוי בהגבלת הקבוצה",
  answer_inquiry: "את המענה",
  edit_answer: "את עריכת התשובה",
  remove_inquiry: "את מחיקת הפנייה",
  set_about: "את השינוי בדף האודות",
};
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const when = (iso: string) => e(hebrewDateTime(new Date(iso)));
const column = (id?: string) => `<bdi dir="ltr">${e((id ?? "").toUpperCase())}</bdi>`;

export const PEOPLE_ACTIONS = new Set([
  "import_people",
  "add_person",
  "edit_person",
  "remove_person",
  "add_group",
  "rename_group",
  "merge_groups",
  "remove_group",
  "group_unlimited",
]);

export const LOAN_ACTIONS = new Set(["borrow", "return", "edit_loan", "remove_loan"]);

export const INQUIRY_ACTIONS = new Set(["answer_inquiry", "edit_answer", "remove_inquiry", "move_inquiry"]);

/** "החזרת כל הספרים של דן לוי: 3", or of everyone */
const describeReturnAll = (d: Entry["detail"]) =>
  `החזרת כל הספרים ${d.name ? `של ${e(d.name)}` : "המושאלים בספרייה"}: ${(d.count ?? 0).toLocaleString("he")}`;

/** "השאלה: דן לוי, 120.05 משנה תורה, כרך 3" */
function describeLoan(action: string, d: Entry["detail"]): string {
  const vols = d.vols?.length ? `, ${d.vols.length === 1 ? "כרך" : "כרכים"} ${e(compressNumbers(d.vols))}` : "";
  const what = `${e(d.name)}, ${d.code ? `<bdi dir="ltr">${e(d.code)}</bdi> ` : ""}${e(d.title)}${vols}`;
  const from = d.from ? ` (היה אצל ${e(d.from)})` : "";
  if (action === "borrow") return `השאלה: ${what}${from}`;
  if (action === "return") return `החזרה: ${what}`;
  if (action === "edit_loan") return `תיקון השאלה: ${what}${from}`;
  return `מחיקת השאלה שנרשמה בטעות: ${what}`;
}

/** What was done to people and groups. */
function describePeople(action: string, d: Entry["detail"]): string {
  const person = `${e(d.name)} (${e(groupLabel(d.group ?? null))})`;
  const group = `"${e(d.group)}"`;
  switch (action) {
    case "import_people":
      return `ייבוא אנשים${d.added === undefined ? "" : `. נוספו: ${d.added.toLocaleString("he")}, עודכנו: ${(d.changed ?? 0).toLocaleString("he")}`}`;
    case "add_person":
      return `הוספת אדם: ${person}`;
    case "edit_person":
      return `עריכת אדם: ${person}${d.on === undefined ? "" : d.on ? ". סומן ללא הגבלה" : ". בוטל הסימון ללא הגבלה"}`;
    case "remove_person":
      return `הסרת אדם: ${person}`;
    case "add_group":
      return `קבוצה חדשה: ${group}`;
    case "rename_group":
      return `שינוי שם קבוצה: "${e(d.from)}" ל-${group}`;
    case "merge_groups":
      return `איחוד הקבוצה "${e(d.from)}" עם ${group}`;
    case "group_unlimited":
      return d.on ? `הקבוצה ${group} סומנה ללא הגבלה` : `הקבוצה ${group} חזרה להגבלה`;
    default:
      return `הסרת הקבוצה ${group}${d.count ? `, אנשים: ${d.count}` : ""}`;
  }
}

/** "העברת 12 ספרים: 380.10-380.30 אל 381.05" */
const describeMove = (d: Entry["detail"]) =>
  `העברת ${d.count === 1 ? "ספר אחד" : `${(d.count ?? 0).toLocaleString("he")} ספרים`}: <bdi dir="ltr">${e(d.from)}-${e(d.to)}</bdi> אל <bdi dir="ltr">${e(d.target)}</bdi>`;

const describeMessage = (d: Entry["detail"]) => `הודעה אל ${e(d.to)}: "${e(d.text)}"`;

/** What was done to an inquiry: 'מענה לפנייה של דן לוי: "..."' */
function describeInquiry(action: string, d: Entry["detail"]): string {
  const whose = `${d.site ? "על האתר " : ""}של ${e(d.name)}`;
  const text = `"${e(d.text)}"`;
  if (action === "answer_inquiry") return `מענה לפנייה ${whose}: ${text}`;
  if (action === "edit_answer") return `עריכת תשובה לפנייה ${whose}: ${text}`;
  if (action === "move_inquiry") return `העברת הפנייה של ${e(d.name)} אל ${whoIn(!!d.site)}: ${text}`;
  return `מחיקת הפנייה ${whose}: ${text}${d.note ? `. הסיבה: ${e(d.note)}` : ""}`;
}

/** Marking a book as one in English, and what was done to referrals. Null for anything else. */
function describeCatalog(action: string, d: Entry["detail"]): string | null {
  const referral = `"${e(d.word)}" ← "${e(d.to)}"`;
  if (action === "mark_english")
    return `${d.on ? "סומן כספר באנגלית" : "בוטל הסימון באנגלית"}: ${d.code ? `<bdi dir="ltr">${e(d.code)}</bdi> ` : ""}${e(d.title)}${d.name ? ` (${e(d.name)})` : ""}`;
  if (action === "make_referrals") return `${(d.count ?? 0).toLocaleString("he")} רשומות "ראה" הפכו להפניות`;
  if (action === "save_referral") return `הפניה: ${referral}`;
  if (action === "remove_referral") return `הסרת הפניה: ${referral}`;
  return null;
}

const CODES: Record<string, string> = {
  library: "קוד הספרייה",
  mapping: "קוד המיפוי",
  librarian: "סיסמת הספרן",
  operator: "סיסמת המפעיל",
};

export function describe(a: Entry): string {
  const catalog =
    describeCatalog(a.action, a.detail) ??
    (a.action === "undo" ? describeCatalog(a.detail.action ?? "", a.detail) : null);
  if (catalog) return a.action === "undo" ? `ביטול: ${catalog}` : catalog;
  if (PEOPLE_ACTIONS.has(a.action)) return describePeople(a.action, a.detail);
  if (LOAN_ACTIONS.has(a.action)) return describeLoan(a.action, a.detail);
  if (INQUIRY_ACTIONS.has(a.action)) return describeInquiry(a.action, a.detail);
  const label = e(a.detail.label);
  const book = `${a.detail.code ? `<bdi dir="ltr">${e(a.detail.code)}</bdi> ` : ""}${e(a.detail.title)}`;
  switch (a.action) {
    case "save_shelves":
      return `מיפוי עמודה ${column(a.detail.column)}`;
    case "import_books":
      return `ייבוא קטלוג. נוספו: ${(a.detail.added ?? 0).toLocaleString("he")}, עודכנו: ${(a.detail.changed ?? 0).toLocaleString("he")}${a.detail.removed ? `, הוסרו: ${a.detail.removed.toLocaleString("he")}` : ""}${a.detail.kept ? `, נשארו כי הם מושאלים: ${a.detail.kept.toLocaleString("he")}` : ""}`;
    case "return_all":
      return describeReturnAll(a.detail);
    case "shelf_config":
      return "שינוי מספר המדפים בעמודות";
    case "set_about":
      return "שינוי בדף האודות";
    case "kiosk_flat":
      return a.detail.on ? "מחשבי הספרייה: מבט על בלבד" : "מחשבי הספרייה: כל התצוגות";
    case "save_sections":
      return `מדורים: ${e(a.detail.note)}`;
    case "add_book":
      return `הוספת ספר: ${book}`;
    case "edit_book":
      return `עריכת ספר: ${book}. השתנו: ${e(fieldNames(a.detail.fields ?? []))}`;
    case "remove_book":
      return `הסרת ספר: ${book}${a.detail.bound ? `, עם ${a.detail.bound} כרוכים` : ""}`;
    case "loan_rules":
      return `כללי השאלה: ${a.detail.days ? `${a.detail.days} ימים` : "בלי הגבלת ימים"}, ${a.detail.max ? `עד ${a.detail.max} ספרים` : "בלי הגבלת כמות"}`;
    case "send_message":
      return describeMessage(a.detail);
    case "remove_message":
      return `מחיקת ${describeMessage(a.detail)}`;
    case "move_books":
      return describeMove(a.detail);
    case "undo":
      if (a.detail.action === "send_message") return `ביטול: ${describeMessage(a.detail)}`;
      if (a.detail.action === "remove_message") return `ביטול: מחיקת ${describeMessage(a.detail)}`;
      if (a.detail.action === "move_books") return `ביטול: ${describeMove(a.detail)}`;
      if (a.detail.action === "return_all") return `ביטול: ${describeReturnAll(a.detail)}`;
      if (a.detail.action === "set_about") return "ביטול השינוי בדף האודות";
      if (a.detail.action === "shelf_config") return "ביטול שינוי מספר המדפים";
      if (INQUIRY_ACTIONS.has(a.detail.action ?? "")) return `ביטול: ${describeInquiry(a.detail.action!, a.detail)}`;
      if (LOAN_ACTIONS.has(a.detail.action ?? "")) return `ביטול: ${describeLoan(a.detail.action!, a.detail)}`;
      if (PEOPLE_ACTIONS.has(a.detail.action ?? "")) return `ביטול: ${describePeople(a.detail.action!, a.detail)}`;
      if (a.detail.action === "add_book") return `ביטול הוספת ספר: ${book}`;
      if (a.detail.action === "edit_book") return `ביטול עריכת ספר: ${book}`;
      if (a.detail.action === "remove_book") return `ביטול הסרת ספר: ${book}`;
      if (a.detail.action === "save_sections") return `ביטול שינוי במדורים: ${e(a.detail.note)}`;
      if (a.detail.action === "import_books") return "ביטול ייבוא קטלוג";
      return `ביטול מיפוי בעמודה ${column(a.detail.column)}`;
    case "change_code":
      return `החלפת ${CODES[a.detail.kind ?? ""] ?? CODES.library}`;
    case "open_library":
      return "פתיחת המיפוי: מיפוי בלי קוד";
    case "lock_library":
      return "נעילת המיפוי: מיפוי עם קוד המיפוי";
    case "register_computer":
      return `הגדרת מחשב ספרייה: ${label}`;
    case "remove_device":
      return `ניתוק מכשיר: ${label}`;
    default:
      return e(a.action);
  }
}

function entryHtml(a: Entry): string {
  const who = a.role === "librarian" ? (a.operator ? "מפעיל האתר" : "ספרן") : e(a.device || "מכשיר");
  const undo = a.undone_at
    ? `<span class="muted">בוטל</span>`
    : UNDOABLE[a.action]
      ? `<button type="button" class="btn small" data-undo="${a.id}" data-action="${e(a.action)}">ביטול</button>`
      : "";
  const forget = `<button type="button" class="btn small quiet" data-forget="${a.id}" aria-label="מחיקה מהיומן">מחיקה</button>`;
  return `<li${a.undone_at ? ` class="is-undone"` : ""}><span><b>${describe(a)}</b><small>${who} · ${when(a.at)}</small></span><span class="log-actions">${undo}${forget}</span></li>`;
}

/** Kinds to choose from; "settings" is everything that is in none of the others. */
export const KINDS: Record<string, { label: string; actions: string[] }> = {
  loans: { label: "השאלות והחזרות", actions: [...LOAN_ACTIONS, "return_all"] },
  books: {
    label: "ספרים",
    actions: [
      "add_book",
      "edit_book",
      "remove_book",
      "import_books",
      "move_books",
      "mark_english",
      "make_referrals",
      "save_referral",
      "remove_referral",
      "save_sections",
    ],
  },
  people: { label: "אנשים וקבוצות", actions: [...PEOPLE_ACTIONS] },
  messages: { label: "הודעות ופניות", actions: ["send_message", "remove_message", ...INQUIRY_ACTIONS] },
  mapping: { label: "מיפוי מדפים", actions: ["save_shelves"] },
  settings: {
    label: "הגדרות, קודים ומכשירים",
    actions: [
      "loan_rules",
      "set_about",
      "shelf_config",
      "kiosk_flat",
      "change_code",
      "open_library",
      "lock_library",
      "register_computer",
      "remove_device",
    ],
  },
  undo: { label: "ביטולים", actions: ["undo"] },
};

let desk: Desk;
/** The newest lines, from the overview, and what the search found when there is one */
let latest: Entry[] = [];
let log: Entry[] = [];
let shown = LOG_FIRST;
let older = false; // the database has more
let failed = false;

const dates = new DateRange();
const words = () => $<HTMLInputElement>("logWords").value.trim();
const kind = () => $<HTMLSelectElement>("logKind").value;
const filtered = () => !dates.empty || !!words() || !!kind();
/** Answers to an older search are dropped */
let turn = 0;

function show() {
  const none = failed ? "לא נטען. נסו שוב." : filtered() ? "לא נמצאו פעולות." : "עדיין אין פעולות";
  fill($("log"), log.slice(0, shown).map(entryHtml).join("") || `<li class="muted">${none}</li>`);
  $("moreLog").hidden = shown >= log.length && !older;
  const count = `${log.length.toLocaleString("he")}${older ? "+" : ""}`;
  $("logCount").textContent =
    !filtered() || !log.length ? "" : log.length === 1 ? "נמצאה פעולה אחת." : `נמצאו ${count} פעולות.`;
  $("logClear").hidden = !filtered();
}

/** The newest lines arrived: they are on the screen unless a search is. */
export function setLog(rows: Entry[]) {
  latest = rows;
  setStatus("log", rows[0] ? `אחרון: ${hebrewDateTime(new Date(rows[0].at))}` : "עדיין ריק");
  if (filtered()) return void (currentPart() === "log" && search(true));
  log = rows;
  older = rows.length === LOG_PAGE;
  failed = false;
  show();
}

const askLog = (before: number | null) =>
  desk.call<{ rows: Entry[] }>("librarian_log", {
    p_before: before,
    p_from: dates.start === null ? null : new Date(dates.start).toISOString(),
    p_to: dates.end === null ? null : new Date(dates.end).toISOString(),
    p_actions: kind() ? `{${KINDS[kind()]!.actions.join(",")}}` : null,
    p_words: words() || null,
  });

/** `keep`: the same search again after something was done, with as many lines open as before */
async function search(keep = false) {
  const now = ++turn;
  if (!keep) shown = LOG_FIRST;
  if (!filtered()) return setLog(latest);
  if (!keep) $("log").innerHTML = waitingRows(4);
  const res = await askLog(null);
  if (now !== turn) return;
  failed = !res;
  log = res?.rows ?? [];
  older = log.length === LOG_PAGE;
  show();
}

async function showMore() {
  if (shown + LOG_STEP > log.length && older) {
    const now = turn;
    const res = await askLog(log.at(-1)!.id);
    if (!res || now !== turn) return;
    log = [...log, ...res.rows];
    older = res.rows.length === LOG_PAGE;
  }
  shown += LOG_STEP;
  show();
}

/** A line leaves the log for good. What it did stays done, and it can no longer be undone. */
async function forgetEntry(id: number) {
  const entry = log.find((a) => a.id === id);
  if (!entry) return;
  const body = `"${plainText(describe(entry))}". מה שהפעולה עשתה יישאר. אי אפשר לשחזר את השורה, ואי אפשר יותר לבטל את הפעולה.`;
  if (!(await ask("למחוק את השורה מהיומן לצמיתות?", { body, yes: "מחיקה לצמיתות", danger: true }))) return;
  if (!(await desk.call("remove_log_entries", { p_ids: `{${id}}` }))) return;
  desk.toast("השורה נמחקה מהיומן");
  log = log.filter((a) => a.id !== id);
  latest = latest.filter((a) => a.id !== id);
  show();
}

function drawDates() {
  $("logDates").innerHTML = dates.html();
  $("logDatesNow").textContent = dates.line();
}

export function initLog(host: Desk) {
  desk = host;
  $("logKind").innerHTML =
    `<option value="">כל הפעולות</option>` +
    Object.entries(KINDS)
      .map(([key, k]) => `<option value="${key}">${k.label}</option>`)
      .join("");
  drawDates();
  let typing = 0;
  $("logWords").addEventListener("input", () => {
    clearTimeout(typing);
    typing = window.setTimeout(() => void search(), 350);
  });
  $("logKind").addEventListener("change", () => void search());
  $("logFilter").addEventListener("submit", (ev) => {
    ev.preventDefault();
    clearTimeout(typing);
    void search();
  });
  $("logDates").addEventListener("click", (ev) => {
    const before = dates.line();
    dates.tap(ev, $("logDates"), drawDates);
    if (dates.line() !== before) void search(); // not for moving between months
  });
  $("logClear").addEventListener("click", () => {
    $<HTMLInputElement>("logWords").value = $<HTMLSelectElement>("logKind").value = "";
    dates.clear();
    drawDates();
    void search();
  });
  $("moreLog").addEventListener("click", (ev) => void working(ev.currentTarget as Element, showMore));
  $("log").addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-forget]");
    if (b) void working(b, () => forgetEntry(Number(b.dataset.forget)));
  });
}
