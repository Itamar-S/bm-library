// The librarian's desk: codes, library computers, connected devices and the action log.

import { ask, waitingRows, working } from "../lib/ask";
import { codeForm, errorText, isOperator, keepToken, token, whoIs } from "../lib/access";
import { initBooks, loadOnce, reloadBooks } from "./books";
import { closePanels, initCatalog, showCatalogState } from "./catalog";
import { initLog, INQUIRY_ACTIONS, LOAN_ACTIONS, PEOPLE_ACTIONS, setLog, UNDOABLE, type Entry } from "./log";
import { initInquiries, loadInquiries, showOperatorCode } from "./inquiries";
import { initLoans, loadLoans } from "./loans";
import { initMessages, loadMessages } from "./messages";
import { initMove } from "./move";
import { currentPart, initParts, setStatus, showDesk, showFirst } from "./parts";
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
import { escapeHtml as e } from "../lib/text";

interface Device {
  id: string;
  label: string;
  kiosk: boolean;
  last_seen: string;
}
interface Overview {
  library_code_set: boolean;
  mapping_code_set?: boolean;
  operator_code_set?: boolean;
  kiosk_flat?: boolean;
  about?: string | null;
  /** absent until the database is upgraded */
  open?: boolean;
  /** absent until the database is upgraded */
  books?: number;
  devices: Device[];
  log: Entry[];
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const login = $<HTMLFormElement>("login");
const desk = $("desk");
const when = (iso: string) => e(hebrewDateTime(new Date(iso)));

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
  setLog(data.log);
  setStatus("books", data.books ? `${data.books.toLocaleString("he")} כותרים` : "עוד אין כותרים");
  mappingCodeSet = data.mapping_code_set ?? true;
  showOperatorCode(!!data.operator_code_set);
  showLock(data.open);
  showCatalogState(data.books);
  $<HTMLInputElement>("kioskFlat").checked = data.kiosk_flat ?? true;
  showAbout(data.about ?? null);
  if (!data.library_code_set) toast("עוד אין קוד לספרייה. קובעים אותו בהגדרות.");
}

/** Whether whoever runs the site opened this page; null before anyone signed in */
let startedAs: boolean | null = null;

/** The screen opens at once, and everything on it is asked for together. */
async function start() {
  // Someone else signed in on the same page: nothing of the last one stays on it
  if (startedAs !== null && startedAs !== isOperator()) return location.reload();
  startedAs = isOperator();
  showDesk();
  show(true);
  const lists = ["loanList", "sentList", "subList", "log"].map($).filter((list) => !list.childElementCount);
  for (const list of lists) list.innerHTML = waitingRows(5);
  await Promise.all([
    refresh(),
    showKiosk(),
    loadSections(),
    loadPeople(),
    loadLoans(),
    messagesToo(),
    loadInquiries(),
  ]);
  // What did not arrive says so, instead of looking as if it is still on its way
  for (const list of lists)
    if (list.querySelector(".waiting")) list.innerHTML = `<li class="muted">לא נטען. רעננו את הדף כדי לנסות שוב.</li>`;
  for (const line of document.querySelectorAll("#home small:empty")) line.textContent = "לא נטען";
  if (currentPart() === "books") void loadOnce();
}

/** Messages are between the librarian and people */
const messagesToo = async () => void (isOperator() || (await loadMessages()));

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
initInquiries({ call, toast, refresh });
initLog({ call, toast, refresh });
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
  if (part === "messages") void messagesToo();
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
});

async function undoOrRemove(b: HTMLButtonElement) {
  const { undo, remove, name, action } = b.dataset;
  if (undo) {
    if (!(await ask(`לבטל ${UNDOABLE[action!]} ולחזור למצב שלפניו?`, { yes: "ביטול הפעולה" }))) return;
    if (await call("undo_action", { p_id: Number(undo) })) toast("הפעולה בוטלה");
    closePanels();
    void loadLoans();
    if (action === "send_message" || action === "remove_message") void messagesToo();
    if (INQUIRY_ACTIONS.has(action!)) void loadInquiries();
    if (action!.endsWith("_referral") || action === "make_referrals") void loadReferrals();
    if (action === "shelf_config") dispatchEvent(new Event("shelves"));
    if (PEOPLE_ACTIONS.has(action!)) void loadPeople();
    else if (
      !["save_shelves", "shelf_config", "return_all", "set_about"].includes(action!) &&
      !LOAN_ACTIONS.has(action!) &&
      !INQUIRY_ACTIONS.has(action!)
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
