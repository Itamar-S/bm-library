// The loans card: who has what, with filters; returning, extending and correcting; the rules.

import { ask, foldAway, working } from "../lib/ask";
import { hebrewDate } from "../lib/hebrew-date";
import {
  daysLate,
  filterLoans,
  heavyBorrowers,
  isLate,
  lateBorrowers,
  loanMonths,
  type Borrower,
  type LoanFilter,
  type LoanRow,
  type LoanStatus,
} from "../lib/loans";
import { byGroup, compareGroups, groupLabel, listName } from "../lib/people";
import { escapeHtml as e } from "../lib/text";
import type { Desk } from "./catalog";
import { saveExcel } from "./excel";
import { setReminders, writeTo } from "./messages";
import { fill, setBadge, setStatus, showFirst } from "./parts";
import { returnAll } from "./history";
import { loadPeople, peopleNow } from "./people";
import { sectionTree } from "./sections";

const FIRST = 8;
const STEP = 20;
const DAY = 86_400_000;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const n = (x: number) => x.toLocaleString("he");
const ltr = (s: string | number) => `<bdi dir="ltr">${e(s)}</bdi>`;
const date = (iso: string | null) => (iso ? hebrewDate(new Date(iso)) : "");
const title = (r: LoanRow) => `${r.title ?? "ללא שם"}${r.vol ? `, כרך ${r.vol}` : ""}`;

let desk: Desk;
let rows: LoanRow[] = [];
let complete = false; // returned loans are loaded only when they are asked for
let loaded = false;
let answer = "";
let shown = FIRST;
let rules: { days: number | null; max: number | null } = { days: null, max: null };
let editing: LoanRow | null = null;
let due: string | null = null;
let busy = false;

export async function loadLoans(): Promise<void> {
  const all = complete || needsAll();
  const res = await desk.call<{ days: number | null; max: number | null; rows: LoanRow[] }>("librarian_loans", {
    p_all: all,
  });
  if (!res) {
    if (!loaded) $("loanState").textContent = "";
    return;
  }
  const now = JSON.stringify([all, res]);
  if (now === answer) return;
  answer = now;
  rows = res.rows;
  rules = { days: res.days, max: res.max };
  complete = all;
  loaded = true;
  showOptions();
  show();
}

// ---- Filters

const field = (name: string) => $<HTMLFormElement>("loanFilter").elements.namedItem(name) as HTMLSelectElement;
const status = () => field("status").value as LoanStatus;
const needsAll = () => status() === "returned" || status() === "all";

function readFilter(): LoanFilter {
  const month = (name: string) => (field(name).value === "" ? null : Number(field(name).value));
  const group = field("group").value;
  return {
    status: status(),
    text: field("text").value,
    group: group === "*" ? null : group,
    section: Number(field("section").value),
    from: month("from"),
    to: month("to"),
  };
}

/** Fills the lists to choose from with what the loans hold, keeping what was chosen. */
function showOptions() {
  const fill = (name: string, first: [string, string], options: [string, string][]) => {
    const select = field(name);
    const now = select.selectedOptions[0]?.textContent;
    select.innerHTML = [first, ...options].map(([v, t]) => `<option value="${e(v)}">${e(t)}</option>`).join("");
    const again = [...select.options].find((o) => o.textContent === now);
    if (again) select.value = again.value;
  };
  const groups = [...new Set(rows.map((r) => r.group))].sort(compareGroups);
  fill(
    "group",
    ["*", "כל הקבוצות"],
    groups.map((g) => [g ?? "", groupLabel(g)]),
  );
  fill(
    "section",
    ["0", "כל המדורים"],
    sectionTree().map((s) => [String(s.n), `${s.n} · ${s.name}`]),
  );
  const months = loanMonths(rows).map((m, i): [string, string] => [String(i), m]);
  fill("from", ["", "מההתחלה"], months);
  fill("to", ["", "עד היום"], months);
  $("rulesNow").textContent = [
    rules.days ? `${rules.days} ימים` : "",
    rules.max ? `עד ${rules.max} ספרים` : "",
    !rules.days && !rules.max ? "בלי הגבלה" : "",
  ]
    .filter(Boolean)
    .join(", ");
  const [days, max] = [$<HTMLInputElement>("loanDays"), $<HTMLInputElement>("loanMax")];
  if (document.activeElement !== days) days.value = String(rules.days ?? "");
  if (document.activeElement !== max) max.value = String(rules.max ?? "");
}

// ---- The list

const days = (x: number) => (x === 1 ? "יום אחד" : x === 2 ? "יומיים" : `${n(x)} ימים`);

function tagHtml(r: LoanRow): string {
  if (r.returned_at) return `<i class="tag done">הוחזר</i>`;
  const late = daysLate(r.due_at);
  return late ? `<i class="tag late">באיחור ${days(late)}</i>` : `<i class="tag out">מושאל</i>`;
}

function rowHtml(r: LoanRow): string {
  const late = !r.returned_at && isLate(r.due_at);
  const dates = r.returned_at
    ? `<span>${e(date(r.borrowed_at))} עד ${e(date(r.returned_at))}</span>`
    : `<span>מאז ${e(date(r.borrowed_at))}</span>${r.due_at ? `<span${late ? ` class="late"` : ""}>${late ? "היה להחזיר עד" : "להחזיר עד"} ${e(date(r.due_at))}</span>` : ""}`;
  return `<li><span class="loan-who"><b>${e(listName(r))}</b>
      <small>${e(groupLabel(r.group))}${r.phone ? ` · ${ltr(r.phone)}` : ""}</small></span>
    <span class="loan-what">${tagHtml(r)}${r.code ? `${ltr(r.code)} ` : ""}${e(title(r))}<small class="facts-line">${dates}</small></span>
    <span class="loan-do">${r.returned_at ? "" : `<button type="button" class="btn small" data-return="${r.id}">החזרה</button>`}
      <button type="button" class="btn small" data-edit="${r.id}">תיקון</button></span></li>`;
}

function show() {
  if (!loaded) return;
  const found = filterLoans(rows, readFilter());
  const open = rows.filter((r) => !r.returned_at);
  const late = open.filter((r) => isLate(r.due_at)).length;
  $("loanState").innerHTML = open.length
    ? `מושאלים עכשיו: <b>${n(open.length)}</b>${late ? `, מהם באיחור: <b class="late">${n(late)}</b>` : ""}.`
    : "אין כרגע ספרים מושאלים.";
  $("returnEverything").hidden = !open.length;
  $("loanCount").textContent = found.length === 1 ? "השאלה אחת" : `${n(found.length)} השאלות`;
  fill($("loanList"), found.slice(0, shown).map(rowHtml).join("") || `<li class="muted">אין השאלות כאלה.</li>`);
  $("moreLoans").hidden = found.length <= shown;
  $("moreLoans").textContent = `הצג עוד (${n(found.length - shown)})`;
  showView();
  const f = readFilter();
  const extra = [f.group !== null, !!f.section, f.from !== null, f.to !== null].filter(Boolean).length;
  $("moreFilters").textContent = extra ? `סינון נוסף (${extra === 1 ? "אחד פעיל" : `${extra} פעילים`})` : "סינון נוסף";
  setStatus(
    "loans",
    late
      ? `${n(open.length)} מושאלים, ${n(late)} באיחור`
      : open.length
        ? `${n(open.length)} מושאלים`
        : "אין ספרים מושאלים",
  );
  setBadge("loans", late, "late");
  $<HTMLButtonElement>("exportLoans").disabled = !found.length;
}

// ---- Whom to remind: people with late books, and people over the amount

type View = "list" | "late" | "heavy";
let view: View = "list";
let listed: Borrower[] = [];

const REMIND: Record<Exclude<View, "list">, string> = {
  late: "שלום, יש אצלך ספרים שעבר הזמן להחזיר אותם. נא להחזיר אותם לספרייה. תודה!",
  heavy: "שלום, יש אצלך יותר ספרים מהכמות המרבית בספרייה. נא להחזיר ספרים שכבר אין בהם צורך. תודה!",
};

function borrowerHtml(b: Borrower): string {
  const worst = Math.max(...b.loans.map((l) => daysLate(l.due_at)));
  const books = b.loans.length === 1 ? "ספר אחד" : `${n(b.loans.length)} ספרים`;
  return `<li><details><summary><span><b>${e(listName(b))}</b>
        <small>${e(groupLabel(b.group))}${b.phone ? ` · ${ltr(b.phone)}` : ""}</small></span>
      <span class="sum">${books}${view === "late" ? ` <i class="tag late">איחור: ${days(worst)}</i>` : ""}</span></summary>
    <ul class="inner">${b.loans
      .map(
        (r) => `<li><span class="loan-what">${tagHtml(r)}${r.code ? `${ltr(r.code)} ` : ""}${e(title(r))}</span>
          <button type="button" class="btn small" data-return="${r.id}">החזרה</button></li>`,
      )
      .join("")}</ul>
    <span class="actions"><button type="button" class="btn small" data-write="${b.id}">כתיבת הודעה</button>
      ${b.loans.length > 1 ? `<button type="button" class="btn small danger" data-return-of="${b.id}">החזרת כל ${n(b.loans.length)} הספרים</button>` : ""}</span></details></li>`;
}

function showView() {
  const late = lateBorrowers(rows);
  const heavy = heavyBorrowers(rows, rules.max);
  setReminders(late, heavy);
  for (const b of $("loanViews").querySelectorAll<HTMLButtonElement>("button")) {
    const name = b.dataset.view as View;
    b.setAttribute("aria-pressed", String(name === view));
    b.querySelector("i")!.textContent = name === "late" ? n(late.length) : name === "heavy" ? n(heavy.length) : "";
  }
  $("loanAll").hidden = view !== "list";
  $("loanPeople").hidden = view === "list";
  if (view === "list") return;
  listed = view === "late" ? late : heavy;
  const note =
    view === "late"
      ? listed.length
        ? "מהאיחור הארוך לקצר."
        : "אין מאחרים. השאלה בלי תאריך החזרה לא נספרת."
      : rules.max === null
        ? "לא נקבעה כמות מרבית. קובעים אותה בהגדרות."
        : listed.length
          ? `מי שיש אצלו יותר מ-${n(rules.max)} ספרים.`
          : `אין אף אחד עם יותר מ-${n(rules.max)} ספרים.`;
  $("borrowerNote").textContent = note;
  $("writeAll").hidden = !listed.length;
  const open = new Set(
    [...$("borrowers").querySelectorAll("details[open] [data-write]")].map((b) => (b as HTMLElement).dataset.write),
  );
  $("borrowers").innerHTML = listed.map(borrowerHtml).join("");
  for (const b of $("borrowers").querySelectorAll<HTMLElement>("[data-write]"))
    if (open.has(b.dataset.write)) b.closest("details")!.open = true;
  showFirst($("borrowers"), 10);
}

async function changeFilter() {
  shown = FIRST;
  if (needsAll() && !complete) await loadLoans();
  else show();
}

async function giveBack(id: number, button: HTMLElement) {
  const r = rows.find((x) => x.id === id)!;
  if (busy || !(await ask(`לרשום שהספר "${title(r)}" הוחזר?`, { yes: "הספר הוחזר" }))) return;
  busy = true;
  const res = await desk.call("return_loans", { p_ids: `{${id}}` });
  busy = false;
  if (res) {
    desk.toast("הספר הוחזר");
    if (!needsAll()) await foldAway(button.closest("li"));
    rows = rows.map((x) => (x.id === id ? { ...x, returned_at: new Date().toISOString() } : x));
    answer = "";
    show();
  }
  void changed();
}

async function changed() {
  await Promise.all([loadLoans(), desk.refresh()]);
}

// ---- Correcting one loan

const dialog = () => $<HTMLDialogElement>("loanDialog");
const input = (name: string) => $<HTMLFormElement>("loanForm").elements.namedItem(name) as HTMLInputElement;

async function openLoan(id: number) {
  if (!peopleNow().length && !(await loadPeople())) return;
  const people = peopleNow();
  editing = rows.find((r) => r.id === id) ?? null;
  const r = editing;
  if (!r) return;
  due = r.due_at;
  $("loanBook").innerHTML = `${r.code ? `${ltr(r.code)} ` : ""}${e(r.title ?? "ללא שם")}`;
  const gone = people.some((p) => p.id === r.person_id)
    ? ""
    : `<option value="${r.person_id}">${e(listName(r))} (הוסר מהרשימה)</option>`;
  input("person").innerHTML =
    gone +
    byGroup(people)
      .map(
        (g) =>
          `<optgroup label="${e(groupLabel(g.name))}">${g.people.map((p) => `<option value="${p.id}">${e(listName(p))}</option>`).join("")}</optgroup>`,
      )
      .join("");
  input("person").value = String(r.person_id);
  $("loanVolField").hidden = (r.vols ?? 1) <= 1;
  input("vol").value = String(r.vol ?? "");
  $("loanDueField").hidden = !!r.returned_at;
  $("loanError").textContent = "";
  input("days").value = "";
  showDue();
  dialog().showModal();
  $("loanHeading").focus({ preventScroll: true });
}

const showDue = () => ($("loanDue").textContent = due ? `להחזיר עד ${date(due)}` : "בלי תאריך החזרה");

async function saveLoan(change: Record<string, unknown>, done: string) {
  if (busy) return;
  busy = true;
  const res = await desk.call<{ unchanged?: boolean }>("save_loan", { p_id: editing!.id, p_loan: change });
  busy = false;
  if (!res) return;
  dialog().close();
  desk.toast(res.unchanged ? "לא היה שינוי" : done);
  if (!res.unchanged) void changed();
}

async function submit() {
  const r = editing!;
  const change: Record<string, unknown> = { person_id: Number(input("person").value), due_at: due };
  if ((r.vols ?? 1) > 1) {
    const text = input("vol").value.trim();
    const vol = Number(text);
    if (text && !(Number.isInteger(vol) && vol >= 1 && vol <= r.vols!)) {
      $("loanError").textContent = `מספר הכרך צריך להיות בין 1 ל-${r.vols}.`;
      return input("vol").focus();
    }
    if (text) change.vol = vol;
  }
  await saveLoan(change, "נשמר");
}

// ---- Excel

async function exportLoans() {
  const found = filterLoans(rows, readFilter());
  const head = [
    "שם משפחה",
    "שם פרטי",
    "קבוצה",
    "טלפון",
    "מספר קטלוגי",
    "שם הספר",
    "כרך",
    "הושאל",
    "להחזיר עד",
    "הוחזר",
    "מצב",
  ];
  const state = (r: LoanRow) => (r.returned_at ? "הוחזר" : isLate(r.due_at) ? "באיחור" : "מושאל");
  await saveExcel("השאלות", [
    {
      sheet: "השאלות",
      rows: [
        head,
        ...found.map((r) => [
          r.family,
          r.first_name,
          r.group,
          r.phone,
          r.code,
          r.title,
          r.vol,
          date(r.borrowed_at),
          date(r.due_at),
          date(r.returned_at),
          state(r),
        ]),
      ],
      widths: [16, 16, 10, 16, 11, 40, 7, 18, 18, 18, 9],
    },
  ]);
}

export function initLoans(host: Desk) {
  desk = host;
  addEventListener("sections", () => loaded && showOptions());
  const filter = $("loanFilter");
  let timer = 0;
  filter.addEventListener("submit", (ev) => ev.preventDefault());
  filter.addEventListener("input", () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => void changeFilter(), 150);
  });
  $("clearLoanFilter").addEventListener("click", () => {
    $<HTMLFormElement>("loanFilter").reset();
    void changeFilter();
  });
  $("moreLoans").addEventListener("click", () => {
    shown += STEP;
    show();
  });
  $("reloadLoans").addEventListener("click", (ev) => void working(ev.currentTarget as Element, loadLoans));
  $("exportLoans").addEventListener("click", () => {
    exportLoans().catch((err: unknown) => {
      console.error(err);
      desk.toast("הפעולה נכשלה. נסו שוב.");
    });
  });
  $("loanViews").addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!button) return;
    view = button.dataset.view as View;
    delete $("borrowers").dataset.shown;
    showView();
  });
  $("writeAll").addEventListener("click", () => {
    if (view !== "list") writeTo(view, REMIND[view]);
  });
  $("loansCard").addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest("button");
    const person = listed.find((b) => b.id === Number(button?.dataset.write));
    if (person && view !== "list") writeTo(person.id, REMIND[view]);
    if (button?.dataset.return) void working(button, () => giveBack(Number(button.dataset.return), button));
    if (button?.dataset.edit) void working(button, () => openLoan(Number(button.dataset.edit)));
    const of = listed.find((b) => b.id === Number(button?.dataset.returnOf));
    if (of && button)
      void working(button, async () => {
        if (await returnAll(desk, of.loans.length, { id: of.id, name: listName(of) })) answer = "";
        await changed();
      });
  });
  $("returnEverything").addEventListener("click", (ev) => {
    const count = rows.filter((r) => !r.returned_at).length;
    void working(ev.currentTarget as Element, async () => {
      if (await returnAll(desk, count)) answer = "";
      await changed();
    });
  });
  addEventListener("loans", () => void loadLoans());

  const saveRules = async () => {
    const read = (id: string) => {
      const text = $<HTMLInputElement>(id).value.trim();
      return text ? Number(text) : null;
    };
    const [days, max] = [read("loanDays"), read("loanMax")];
    if ([days, max].some((x) => x !== null && !(Number.isInteger(x) && x >= 1 && x <= 1000)))
      return desk.toast("צריך מספר בין 1 ל-1000, או להשאיר ריק.");
    if (!(await desk.call("set_loan_rules", { p_days: days, p_max: max }))) return;
    desk.toast("הכללים נשמרו");
    void changed();
  };
  $("loanRules").addEventListener("submit", (ev) => {
    ev.preventDefault();
    void working(ev.submitter, saveRules);
  });

  const form = $("loanForm");
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void working(ev.submitter, submit);
  });
  // Enter in the days field sets the date, and does not save yet
  input("days").addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    form.querySelector<HTMLButtonElement>('[data-days="own"]')!.click();
  });
  form.addEventListener("click", async (ev) => {
    const button = (ev.target as HTMLElement).closest("button");
    if (button?.dataset.days) {
      // As many days as the librarian chose, from 1 to 999
      let days = Number(button.dataset.days);
      if (button.dataset.days === "own") {
        const typed = input("days").value.trim();
        days = /^\d{1,3}$/.test(typed) ? Number(typed) : 0;
        if (!days) {
          $("loanError").textContent = "כמה ימים? מספר בין 1 ל-999.";
          return input("days").focus();
        }
        $("loanError").textContent = "";
      }
      // From today for a loan that is late, or else from its last day
      const from = Math.max(Date.now(), due ? Date.parse(due) : 0);
      due = button.dataset.days === "none" ? null : new Date(from + days * DAY).toISOString();
      showDue();
    } else if (button?.id === "closeLoan") dialog().close();
    else if (button?.id === "removeLoan") {
      const body = "אם הספר חזר, עדיף ללחוץ על החזרה. אפשר לבטל ביומן הפעולות.";
      if (await ask("למחוק את ההשאלה הזאת, כאילו לא נרשמה?", { body, yes: "מחיקה", danger: true }))
        void working(button, () => saveLoan({ removed: true }, "ההשאלה נמחקה"));
    }
  });
}
