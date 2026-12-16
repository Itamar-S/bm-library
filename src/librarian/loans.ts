// The loans card: who has what, with filters; returning, extending and correcting; the rules.

import { hebrewDate } from "../lib/hebrew-date";
import { filterLoans, isLate, loanMonths, type LoanFilter, type LoanRow, type LoanStatus } from "../lib/loans";
import { byGroup, compareGroups, groupLabel, listName, type Person } from "../lib/people";
import { escapeHtml as e } from "../lib/text";
import type { Desk } from "./catalog";
import { saveExcel } from "./excel";
import { setStatus } from "./parts";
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
  if (!res) return;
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

function rowHtml(r: LoanRow): string {
  const late = !r.returned_at && isLate(r.due_at);
  const dates = r.returned_at
    ? `${e(date(r.borrowed_at))} עד ${e(date(r.returned_at))}`
    : `מאז ${e(date(r.borrowed_at))}${r.due_at ? ` · <span${late ? ` class="late"` : ""}>${late ? "באיחור, היה להחזיר עד" : "להחזיר עד"} ${e(date(r.due_at))}</span>` : ""}`;
  return `<li><span class="loan-who"><b>${e(listName(r))}</b>
      <small>${e(groupLabel(r.group))}${r.phone ? ` · ${ltr(r.phone)}` : ""}</small></span>
    <span class="loan-what">${r.code ? `${ltr(r.code)} ` : ""}${e(title(r))}<small>${dates}</small></span>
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
  $("loanCount").textContent = `${found.length === 1 ? "השאלה אחת" : `${n(found.length)} השאלות`} לפי הסינון`;
  $("loanList").innerHTML = found.slice(0, shown).map(rowHtml).join("");
  $("moreLoans").hidden = found.length <= shown;
  $("moreLoans").textContent = `הצג עוד (${n(found.length - shown)})`;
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
    late > 0,
  );
  $<HTMLButtonElement>("exportLoans").disabled = !found.length;
}

async function changeFilter() {
  shown = FIRST;
  if (needsAll() && !complete) await loadLoans();
  else show();
}

async function giveBack(id: number) {
  const r = rows.find((x) => x.id === id)!;
  if (busy || !confirm(`לרשום שהספר "${title(r)}" הוחזר?`)) return;
  busy = true;
  const res = await desk.call("return_loans", { p_ids: `{${id}}` });
  busy = false;
  if (res) desk.toast("הספר הוחזר");
  await changed();
}

async function changed() {
  await Promise.all([loadLoans(), desk.refresh()]);
}

// ---- Correcting one loan

const dialog = () => $<HTMLDialogElement>("loanDialog");
const input = (name: string) => $<HTMLFormElement>("loanForm").elements.namedItem(name) as HTMLInputElement;

async function openLoan(id: number) {
  const res = await desk.call<{ people: Person[] }>("librarian_people");
  editing = rows.find((r) => r.id === id) ?? null;
  const r = editing;
  if (!res || !r) return;
  due = r.due_at;
  $("loanBook").innerHTML = `${r.code ? `${ltr(r.code)} ` : ""}${e(r.title ?? "ללא שם")}`;
  const gone = res.people.some((p) => p.id === r.person_id)
    ? ""
    : `<option value="${r.person_id}">${e(listName(r))} (הוסר מהרשימה)</option>`;
  input("person").innerHTML =
    gone +
    byGroup(res.people)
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
  showDue();
  dialog().showModal();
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
  if (!res.unchanged) await changed();
}

function submit() {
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
  void saveLoan(change, "נשמר");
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
  $("reloadLoans").addEventListener("click", () => void loadLoans());
  $("exportLoans").addEventListener("click", () => {
    exportLoans().catch((err: unknown) => {
      console.error(err);
      desk.toast("הפעולה נכשלה. נסו שוב.");
    });
  });
  $("loanList").addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest("button");
    if (button?.dataset.return) void giveBack(Number(button.dataset.return));
    if (button?.dataset.edit) void openLoan(Number(button.dataset.edit));
  });

  $("loanRules").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const read = (id: string) => {
      const text = $<HTMLInputElement>(id).value.trim();
      return text ? Number(text) : null;
    };
    const [days, max] = [read("loanDays"), read("loanMax")];
    if ([days, max].some((x) => x !== null && !(Number.isInteger(x) && x >= 1 && x <= 1000)))
      return desk.toast("צריך מספר בין 1 ל-1000, או להשאיר ריק.");
    if (!(await desk.call("set_loan_rules", { p_days: days, p_max: max }))) return;
    desk.toast("הכללים נשמרו");
    await changed();
  });

  const form = $("loanForm");
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    submit();
  });
  form.addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest("button");
    if (button?.dataset.days) {
      // From today for a loan that is late, or else from its last day
      const from = Math.max(Date.now(), due ? Date.parse(due) : 0);
      due = button.dataset.days === "none" ? null : new Date(from + Number(button.dataset.days) * DAY).toISOString();
      showDue();
    } else if (button?.id === "closeLoan") dialog().close();
    else if (button?.id === "removeLoan") {
      if (confirm("למחוק את ההשאלה הזאת, כאילו לא נרשמה? אם הספר חזר, עדיף ללחוץ על החזרה. אפשר לבטל ביומן הפעולות."))
        void saveLoan({ removed: true }, "ההשאלה נמחקה");
    }
  });
}
