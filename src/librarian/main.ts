// The librarian's desk: codes, library computers, connected devices and the action log.

import { ask, waitingRows, working } from "../lib/ask";
import { codeForm, errorText, keepToken, token, whoIs } from "../lib/access";
import { fieldNames, initBooks, loadOnce, reloadBooks } from "./books";
import { closePanels, initCatalog, showCatalogState } from "./catalog";
import { initInquiries, loadInquiries } from "./inquiries";
import { initLoans, loadLoans } from "./loans";
import { initMessages, loadMessages } from "./messages";
import { initMove } from "./move";
import { currentPart, fill, initParts, setStatus, showFirst } from "./parts";
import { initPeople, loadPeople } from "./people";
import { initReferrals, loadReferrals } from "./referrals";
import { initSections, loadSections } from "./sections";
import { initShelves } from "./shelves";
import { DEFAULT_ABOUT } from "../lib/about";
import { hebrewDateTime } from "../lib/hebrew-date";
import { markup } from "../lib/markup";
import { firstBooks } from "./store";
import { rpc } from "../lib/rest";
import "../lib/test-banner";
import { groupLabel } from "../lib/people";
import { compressNumbers, escapeHtml as e } from "../lib/text";

interface Device {
  id: string;
  label: string;
  kiosk: boolean;
  last_seen: string;
}
interface Entry {
  id: number;
  at: string;
  role: string;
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
  };
  undone_at: string | null;
}
interface Overview {
  library_code_set: boolean;
  mapping_code_set?: boolean;
  kiosk_flat?: boolean;
  about?: string | null;
  /** absent until the database is upgraded */
  open?: boolean;
  /** absent until the database is upgraded */
  books?: number;
  devices: Device[];
  log: Entry[];
}

const LOG_PAGE = 50; // entries per answer
const LOG_FIRST = 10;
const LOG_STEP = 20;
/** Actions that can be undone, and what the question calls them. */
const UNDOABLE: Record<string, string> = {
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
  set_about: "את השינוי בדף האודות",
};
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const login = $<HTMLFormElement>("login");
const desk = $("desk");
const when = (iso: string) => e(hebrewDateTime(new Date(iso)));
const column = (id?: string) => `<bdi dir="ltr">${e((id ?? "").toUpperCase())}</bdi>`;

function show(signedIn: boolean) {
  login.hidden = signedIn;
  desk.hidden = !signedIn;
  $("signOut").hidden = !signedIn;
  if (signedIn) return;
  for (const id of ["bookDialog", "personDialog", "loanDialog"]) $<HTMLDialogElement>(id).close();
  login.querySelector("input")!.focus();
}

/** Runs a librarian function. Null when it failed: the reason was already shown. */
async function call<T extends object>(name: string, args: Record<string, unknown> = {}): Promise<T | null> {
  try {
    const params = { p_token: token("librarian"), ...args };
    type Result = T & { error?: string };
    const res =
      name === "librarian_books" && args.p_since === null
        ? await firstBooks<Result>(params)
        : await rpc<Result>(name, params);
    if (!res.error) return res;
    if (res.error === "unauthorized") {
      keepToken("librarian", null);
      show(false);
      toast("החיבור הסתיים. היכנסו שוב.");
    } else toast(errorText(res.error));
  } catch (err) {
    // An answer with an error code came from the server: the network is fine, the action failed
    const answered = err instanceof Error && /^[a-z_]+: \d{3} /.test(err.message);
    toast(
      answered
        ? "השרת לא הצליח לבצע את הפעולה. נסו שוב, ואם זה חוזר, ספרו למי שמתחזק את האתר."
        : "אין חיבור כרגע. בדקו את הרשת ונסו שוב.",
    );
  }
  return null;
}

const PEOPLE_ACTIONS = new Set([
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

const LOAN_ACTIONS = new Set(["borrow", "return", "edit_loan", "remove_loan"]);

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

function describe(a: Entry): string {
  const catalog =
    describeCatalog(a.action, a.detail) ??
    (a.action === "undo" ? describeCatalog(a.detail.action ?? "", a.detail) : null);
  if (catalog) return a.action === "undo" ? `ביטול: ${catalog}` : catalog;
  if (PEOPLE_ACTIONS.has(a.action)) return describePeople(a.action, a.detail);
  if (LOAN_ACTIONS.has(a.action)) return describeLoan(a.action, a.detail);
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
      if (LOAN_ACTIONS.has(a.detail.action ?? "")) return `ביטול: ${describeLoan(a.detail.action!, a.detail)}`;
      if (PEOPLE_ACTIONS.has(a.detail.action ?? "")) return `ביטול: ${describePeople(a.detail.action!, a.detail)}`;
      if (a.detail.action === "add_book") return `ביטול הוספת ספר: ${book}`;
      if (a.detail.action === "edit_book") return `ביטול עריכת ספר: ${book}`;
      if (a.detail.action === "remove_book") return `ביטול הסרת ספר: ${book}`;
      if (a.detail.action === "save_sections") return `ביטול שינוי במדורים: ${e(a.detail.note)}`;
      if (a.detail.action === "import_books") return "ביטול ייבוא קטלוג";
      return `ביטול מיפוי בעמודה ${column(a.detail.column)}`;
    case "change_code":
      return a.detail.kind === "librarian"
        ? "החלפת סיסמת הספרן"
        : a.detail.kind === "mapping"
          ? "החלפת קוד המיפוי"
          : "החלפת קוד הספרייה";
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
  const who = a.role === "librarian" ? "ספרן" : e(a.device || "מכשיר");
  const undo = a.undone_at
    ? `<span class="muted">בוטל</span>`
    : UNDOABLE[a.action]
      ? `<button type="button" class="btn small" data-undo="${a.id}" data-action="${e(a.action)}">ביטול</button>`
      : "";
  const forget = `<button type="button" class="btn small quiet" data-forget="${a.id}" aria-label="מחיקה מהיומן">מחיקה</button>`;
  return `<li${a.undone_at ? ` class="is-undone"` : ""}><span><b>${describe(a)}</b><small>${who} · ${when(a.at)}</small></span><span class="log-actions">${undo}${forget}</span></li>`;
}

const deviceHtml = (d: Device) =>
  `<li><span><b>${e(d.label || "מכשיר")}</b><small>פעילות אחרונה: ${when(d.last_seen)}</small></span>
    <button type="button" class="btn small" data-remove="${e(d.id)}" data-name="${e(d.label)}"${d.kiosk ? " data-kiosk" : ""}>${d.kiosk ? "ביטול ההגדרה" : "ניתוק"}</button></li>`;

let libraryOpen = false;
let mappingCodeSet = true;
function showLock(open: boolean | undefined) {
  setStatus("settings", open === undefined ? "קודים ומכשירים" : open ? "המיפוי פתוח" : "המיפוי נעול");
  $("lockCard").hidden = open === undefined;
  libraryOpen = !!open;
  $("lockState").innerHTML = open
    ? "<b>המיפוי פתוח.</b> כל אחד יכול למפות מדפים בלי קוד. כדי לבחור שם עדיין צריך את קוד הספרייה."
    : `<b>המיפוי נעול.</b> כדי למפות מזינים את קוד המיפוי, פעם אחת בכל מכשיר, גם במחשבי הספרייה. קוד הספרייה משמש רק לבחירת שם.${
        mappingCodeSet ? "" : " <b>עוד לא נקבע קוד מיפוי:</b> קובעים אותו תחת החלפת קודים."
      }`;
  $("lockToggle").textContent = open ? "נעילת המיפוי" : "פתיחת המיפוי";
}

$("lockToggle").addEventListener("click", (ev) =>
  working(ev.currentTarget as Element, async () => {
    const open = !libraryOpen;
    const body = "כל מי שמכיר את כתובת האתר יוכל למפות מדפים בלי קוד.";
    if (open && !(await ask("לפתוח את המיפוי?", { body, yes: "פתיחת המיפוי" }))) return;
    if (!(await call("set_open", { p_open: open }))) return;
    showLock(open);
    toast(open ? "המיפוי פתוח" : "המיפוי נעול");
    void refresh();
  }),
);

let log: Entry[] = [];
let logShown = LOG_FIRST;
let logMore = false; // the database has older entries
function showLog() {
  fill($("log"), log.slice(0, logShown).map(entryHtml).join("") || `<li class="muted">עדיין אין פעולות</li>`);
  $("moreLog").hidden = logShown >= log.length && !logMore;
  setStatus("log", log[0] ? `אחרון: ${hebrewDateTime(new Date(log[0].at))}` : "עדיין ריק");
}

/** Whether this is a library computer: asked once, and again after it became one. */
async function showKiosk() {
  const here = await whoIs("library").catch(() => ({ role: null, kiosk: false, label: "" }));
  $("kioskState").textContent = here.kiosk
    ? `מוגדר כמחשב ספרייה בשם "${here.label}". לא צריך בו קוד.`
    : "במחשב ספרייה לא צריך קוד. הגדירו רק מחשב שעומד בספרייה.";
  $("kioskForm").hidden = !!here.kiosk;
  $("kioskOff").hidden = !here.kiosk;
}

let aboutShown = "";
const previewAbout = () =>
  ($("aboutPreview").innerHTML = markup($<HTMLTextAreaElement>("aboutText").value.trim() || DEFAULT_ABOUT));
$("aboutText").addEventListener("input", previewAbout);
/** Fills the form, unless something is being written in it. */
function showAbout(text: string | null) {
  const field = $<HTMLTextAreaElement>("aboutText");
  if (field.value !== aboutShown) return;
  field.value = aboutShown = text ?? DEFAULT_ABOUT;
  previewAbout();
  $("aboutNow").textContent = text === null ? "הטקסט המקורי" : "";
}

$("aboutForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  void working(ev.submitter, async () => {
    const field = $<HTMLTextAreaElement>("aboutText");
    const text = field.value.trim();
    const res = await call<{ unchanged?: boolean }>("set_about", { p_text: text === DEFAULT_ABOUT ? "" : text });
    if (!res) return;
    aboutShown = field.value;
    toast(res.unchanged ? "לא היה שינוי" : "נשמר");
    await refresh();
  });
});

$("kioskFlat").addEventListener("change", async (ev) => {
  const box = ev.currentTarget as HTMLInputElement;
  const on = box.checked;
  if (!(await call("set_kiosk_flat", { p_on: on }))) return void (box.checked = !on);
  toast(on ? "במחשבי הספרייה יהיה מבט על בלבד" : "במחשבי הספרייה יהיו כל התצוגות");
  void refresh();
});

async function refresh() {
  const data = await call<Overview>("librarian_overview");
  if (!data) return;
  const kiosks = data.devices.filter((d) => d.kiosk);
  const others = data.devices.filter((d) => !d.kiosk);
  $("kiosks").innerHTML = kiosks.map(deviceHtml).join("") || `<li class="muted">עוד לא הוגדרו מחשבי ספרייה</li>`;
  $("kioskNow").textContent = kiosks.length ? String(kiosks.length) : "";
  $("devices").innerHTML = others.map(deviceHtml).join("") || `<li class="muted">אין מכשירים מחוברים</li>`;
  showFirst($("devices"), 5);
  $("deviceCount").textContent = String(others.length);
  log = data.log;
  logMore = data.log.length === LOG_PAGE;
  showLog();
  setStatus("books", data.books ? `${data.books.toLocaleString("he")} כותרים` : "עוד אין כותרים");
  mappingCodeSet = data.mapping_code_set ?? true;
  showLock(data.open);
  showCatalogState(data.books);
  $<HTMLInputElement>("kioskFlat").checked = data.kiosk_flat ?? true;
  showAbout(data.about ?? null);
  if (!data.library_code_set) toast("עוד אין קוד לספרייה. קובעים אותו בהגדרות.");
}

/** The screen opens at once, and everything on it is asked for together. */
async function start() {
  show(true);
  const lists = ["loanList", "sentList", "subList", "log"].map($).filter((list) => !list.childElementCount);
  for (const list of lists) list.innerHTML = waitingRows(5);
  await Promise.all([
    refresh(),
    showKiosk(),
    loadSections(),
    loadPeople(),
    loadLoans(),
    loadMessages(),
    loadInquiries(),
  ]);
  // What did not arrive says so, instead of looking as if it is still on its way
  for (const list of lists)
    if (list.querySelector(".waiting")) list.innerHTML = `<li class="muted">לא נטען. רעננו את הדף כדי לנסות שוב.</li>`;
  for (const line of document.querySelectorAll("#home small:empty")) line.textContent = "לא נטען";
  if (currentPart() === "books") void loadOnce();
}

codeForm(login, "librarian", () => void start());
initCatalog({ call, toast, refresh });
initSections({ call, toast, refresh });
initBooks({ call, toast, refresh });
initPeople({ call, toast, refresh });
initReferrals({ call, toast, refresh });
initLoans({ call, toast, refresh });
initMove({ call, toast, refresh }, reloadBooks);
initShelves({ call, toast, refresh });
initMessages({ call, toast, refresh }, loadLoans);
initInquiries({ call, toast, refresh }, loadMessages);
// Others borrow and return meanwhile: the list and the log are asked for again when they are opened
initParts((part, finished) => {
  if (desk.hidden) return;
  // Keep batches of incoming books out of the slide. A search can still start the load immediately.
  if (part === "books") {
    void finished.then(() => {
      if (!desk.hidden && currentPart() === part) void loadOnce();
    });
  }
  if (part === "loans" || part === "messages") void loadLoans();
  if (part === "messages" || part === "") void loadInquiries();
  if (part === "messages") void loadMessages();
  if (part === "log") void refresh();
});

$("signOut").addEventListener("click", async () => {
  const t = token("librarian");
  keepToken("librarian", null);
  show(false);
  await rpc("sign_out", { p_token: t }).catch(() => {});
});

const KIOSK_OFF = "יהיו בו שוב כל התצוגות של המפה, וכדי לבחור בו שם יהיה צריך להזין את קוד הספרייה.";

async function registerComputer() {
  const res = await call<{ token: string }>("register_computer", { p_label: $<HTMLInputElement>("kioskName").value });
  if (!res) return;
  const old = token("library");
  keepToken("library", res.token);
  if (old) await rpc("sign_out", { p_token: old }).catch(() => {});
  toast("המחשב הוגדר כמחשב ספרייה");
  void refresh();
  await showKiosk();
}
/** This computer stops being a library computer. The others are in the list under it. */
$("kioskOff").addEventListener("click", (ev) =>
  working(ev.currentTarget as Element, async () => {
    if (!(await ask("לבטל את ההגדרה במחשב הזה?", { body: KIOSK_OFF, yes: "ביטול ההגדרה" }))) return;
    const t = token("library");
    const done = await rpc("sign_out", { p_token: t }).then(
      () => true,
      () => false,
    );
    if (!done) return toast(errorText("offline"));
    keepToken("library", null);
    toast("המחשב כבר לא מחשב ספרייה");
    await Promise.all([refresh(), showKiosk()]);
  }),
);
$("kioskForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  void working(ev.submitter, registerComputer);
});

for (const form of document.querySelectorAll<HTMLFormElement>("[data-code]"))
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const input = form.querySelector("input")!;
    void working(ev.submitter, async () => {
      if (!(await call("change_code", { p_kind: form.dataset.code, p_code: input.value }))) return;
      input.value = "";
      toast("הקוד הוחלף");
      void refresh();
    });
  });

desk.addEventListener("click", (ev) => {
  const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-undo], [data-remove]");
  if (b) void working(b, () => undoOrRemove(b));
  const f = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-forget]");
  if (f) void working(f, () => forgetEntry(Number(f.dataset.forget)));
});

/** A line leaves the log for good. What it did stays done, and it can no longer be undone. */
async function forgetEntry(id: number) {
  const entry = log.find((a) => a.id === id);
  if (!entry) return;
  const body = `"${entry.action === "undo" ? "ביטול" : describe(entry).replace(/<[^>]+>/g, "")}". מה שהפעולה עשתה יישאר. אי אפשר לשחזר את השורה, ואי אפשר יותר לבטל את הפעולה.`;
  if (!(await ask("למחוק את השורה מהיומן לצמיתות?", { body, yes: "מחיקה לצמיתות", danger: true }))) return;
  if (!(await call("remove_log_entries", { p_ids: `{${id}}` }))) return;
  toast("השורה נמחקה מהיומן");
  log = log.filter((a) => a.id !== id);
  showLog();
}

async function undoOrRemove(b: HTMLButtonElement) {
  const { undo, remove, name, action } = b.dataset;
  if (undo) {
    if (!(await ask(`לבטל ${UNDOABLE[action!]} ולחזור למצב שלפניו?`, { yes: "ביטול הפעולה" }))) return;
    if (await call("undo_action", { p_id: Number(undo) })) toast("הפעולה בוטלה");
    closePanels();
    void loadLoans();
    if (action === "send_message" || action === "remove_message") void loadMessages();
    if (action!.endsWith("_referral") || action === "make_referrals") void loadReferrals();
    if (action === "shelf_config") dispatchEvent(new Event("shelves"));
    if (PEOPLE_ACTIONS.has(action!)) void loadPeople();
    else if (
      !["save_shelves", "shelf_config", "return_all", "set_about"].includes(action!) &&
      !LOAN_ACTIONS.has(action!)
    ) {
      void reloadBooks();
      void loadSections();
    }
    await refresh();
  } else if (b.dataset.kiosk !== undefined) {
    if (!(await ask(`לבטל את ההגדרה של "${name}" כמחשב ספרייה?`, { body: KIOSK_OFF, yes: "ביטול ההגדרה" }))) return;
    if (await call("remove_device", { p_id: remove })) toast("ההגדרה בוטלה");
    await Promise.all([refresh(), showKiosk()]); // it may be this computer
  } else {
    const body = "כדי לחזור יהיה צריך להזין את הקוד.";
    if (!(await ask(`לנתק את "${name}"?`, { body, yes: "ניתוק", danger: true }))) return;
    if (await call("remove_device", { p_id: remove })) toast("המכשיר נותק");
    await refresh();
  }
}

async function showMoreLog() {
  if (logShown + LOG_STEP > log.length && logMore) {
    const data = await call<Overview>("librarian_overview", { p_before: log.at(-1)!.id });
    if (!data) return;
    log.push(...data.log);
    logMore = data.log.length === LOG_PAGE;
  }
  logShown += LOG_STEP;
  showLog();
}
$("moreLog").addEventListener("click", (ev) => void working(ev.currentTarget as Element, showMoreLog));

let toastTimer = 0;
function toast(text: string) {
  const el = $("toast");
  el.textContent = text;
  el.hidden = false;
  el.classList.remove("out");
  // Opened again each time, so it is above an open dialog
  if (el.matches(":popover-open")) el.hidePopover();
  el.showPopover();
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.classList.add("out");
    toastTimer = window.setTimeout(() => (el.hidden = true), 250);
  }, 3500);
}

if (token("librarian")) void start();
else show(false);
