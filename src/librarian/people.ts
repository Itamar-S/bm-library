// The people card: groups and their people, one person's form, and the list from Excel.

import { ask, askLeave, working } from "../lib/ask";
import type { Cell } from "../lib/books";
import {
  byGroup,
  findPeople,
  fullName,
  groupLabel,
  listName,
  matchPeople,
  parsePeople,
  PEOPLE_COLUMNS,
  toPeopleSheet,
  type Person,
  type PersonRow,
} from "../lib/people";
import { escapeHtml as e } from "../lib/text";
import type { Desk } from "./catalog";
import { readExcel, saveExcel } from "./excel";
import { historyFold, personHistory, returnAll } from "./history";
import { setStatus, showFirst } from "./parts";

const LISTED = 100;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const n = (x: number) => x.toLocaleString("he");
const count = (x: number) => (x === 1 ? "איש אחד" : `${n(x)} אנשים`);

let desk: Desk;
let people: Person[] = [];
let groups: { id: number; name: string; unlimited?: boolean }[] = [];
let stamp: string | null = null;
/** What the form was filled from: the database refuses to save over anything newer. */
let seen: string | null = null;
let opening = 0;
let answer = "";
let editing: Person | null = null;
let before = "";
let busy = false;

/** Asks again and shows the answer. False when it failed: the reason was shown. */
export async function loadPeople(): Promise<boolean> {
  const res = await desk.call<{ stamp: string | null; groups: typeof groups; people: Person[] }>("librarian_people");
  if (!res) {
    if (!answer) $("peopleState").textContent = "לא נטען. רעננו את הדף כדי לנסות שוב.";
    return false;
  }
  const now = JSON.stringify(res);
  if (now === answer) return true;
  answer = now;
  ({ people, groups, stamp } = res);
  show();
  return true;
}

/** For choosing whom to write to. */
export const peopleNow = () => people;

// ---- Showing

const FREE = `<i class="tag free">ללא הגבלה</i>`;
const isFreeGroup = (name: string | null) => !!name && !!groups.find((g) => g.name === name)?.unlimited;

const personHtml = (p: Person, withGroup = false) =>
  `<li><button type="button" data-person="${p.id}"><span>${e(listName(p))}${p.unlimited || (withGroup && isFreeGroup(p.group)) ? ` ${FREE}` : ""}<small>${[
    withGroup ? e(groupLabel(p.group)) : "",
    p.shiur ? `שיעור ${e(p.shiur)}` : "",
    p.phone ? `<bdi dir="ltr" class="phone">${e(p.phone)}</bdi>` : "",
  ]
    .filter(Boolean)
    .join(" · ")}</small></span></button></li>`;

function show() {
  $("peopleState").textContent = people.length
    ? `${count(people.length)} ב-${n(groups.length)} קבוצות.`
    : "עוד אין כאן אנשים. ייבאו רשימה מאקסל או הוסיפו אחד אחד.";
  setStatus("people", people.length ? `${count(people.length)}, ${n(groups.length)} קבוצות` : "הרשימה עוד ריקה");
  $<HTMLButtonElement>("exportPeople").disabled = !people.length;
  const open = new Set(
    [...$("peopleGroups").querySelectorAll<HTMLDetailsElement>("[data-group][open]")].map((d) => d.dataset.group),
  );
  const ids = new Map(groups.map((g) => [g.name, g.id]));
  $("peopleGroups").innerHTML = byGroup(
    people,
    groups.map((g) => g.name),
  )
    .map(({ name, people: list }) => {
      const id = name === null ? "" : String(ids.get(name));
      return `<details data-group="${id}"${open.has(id) ? " open" : ""}>
        <summary data-count="${n(list.length)}">${e(groupLabel(name))}${isFreeGroup(name) ? ` ${FREE}` : ""}</summary>
        ${
          name === null
            ? ""
            : `<details class="edit-group"><summary>עריכת הקבוצה</summary>
          <label class="check"><input type="checkbox" data-group-free${isFreeGroup(name) ? " checked" : ""} /><span>ללא הגבלה<small>בלי תאריך החזרה ובלי כמות מרבית, לכל מי שבקבוצה</small></span></label><form class="row group-form"><label>שם הקבוצה<input value="${e(name)}" maxlength="60" required /></label>
          <button type="submit" class="btn">שמירה</button>
          <button type="button" class="btn danger" data-remove-group>הסרת הקבוצה</button></form></details>`
        }
        <ul class="found">${list.map((p) => personHtml(p)).join("")}</ul></details>`;
    })
    .join("");
  for (const list of $("peopleGroups").querySelectorAll<HTMLElement>(".found")) showFirst(list, 12);
  dispatchEvent(new Event("people"));
  $("groupNames").innerHTML = groups.map((g) => `<option value="${e(g.name)}"></option>`).join("");
  search();
}

function search() {
  const query = $<HTMLInputElement>("personSearch").value;
  const box = $("personResults");
  if (!query.trim()) {
    box.innerHTML = "";
    return showFirst(box, 8);
  }
  const found = findPeople(people, query);
  box.innerHTML = found.map((p) => personHtml(p, true)).join("") || `<li class="muted">לא נמצא שם כזה.</li>`;
  delete box.dataset.shown;
  showFirst(box, 8);
}

// ---- One person

const FIELDS = PEOPLE_COLUMNS.map(([, field]) => field);
const dialog = () => $<HTMLDialogElement>("personDialog");
const form = () => $<HTMLFormElement>("personForm");
const input = (field: string) => form().elements.namedItem(field) as HTMLInputElement;
const snapshot = () => JSON.stringify([...FIELDS.map((f) => input(f).value), input("unlimited").checked]);
const leave = async () => !busy && (snapshot() === before || askLeave());

async function openPerson(id: number | null) {
  // The form opens with what is in memory; a change by someone else arrives a moment later
  if (stamp === null && !(await loadPeople())) return;
  const person = id === null ? null : (people.find((p) => p.id === id) ?? null);
  if (id !== null && !person) return desk.toast("האדם הזה כבר לא ברשימה.");
  fillForm(person);
  dialog().showModal();
  if (person) $("personHeading").focus({ preventScroll: true });
  else input("family").focus();
  const now = ++opening;
  if (!(await loadPeople()) || now !== opening || !dialog().open) return;
  const fresh = person && people.find((p) => p.id === person.id);
  if (fresh === undefined) {
    dialog().close();
    return desk.toast("האדם הזה כבר לא ברשימה.");
  }
  if (JSON.stringify(fresh) === JSON.stringify(person)) seen = stamp;
  // A form that was already touched keeps its stamp, so saving it is refused
  else if (snapshot() === before) fillForm(fresh);
}

let refillHistory = async () => {};

function fillForm(person: Person | null) {
  editing = person;
  seen = stamp;
  $("personHeading").textContent = editing ? "עריכת אדם" : "אדם חדש";
  for (const field of FIELDS) input(field).value = editing?.[field] ?? "";
  input("unlimited").checked = !!editing?.unlimited;
  showGroupNote();
  $("personError").textContent = "";
  $("removePerson").hidden = !editing;
  const id = editing?.id;
  if (id === undefined) $("personHistory").innerHTML = "";
  else refillHistory = historyFold($("personHistory"), () => personHistory(desk, id));
  before = snapshot();
}

/** Someone in a group without limits has none either, whatever is marked here. */
function showGroupNote() {
  const free = isFreeGroup(input("group").value.trim());
  $("personFreeNote").textContent = free
    ? "הקבוצה כולה ללא הגבלה, אז גם האדם הזה."
    : "בלי תאריך החזרה ובלי כמות מרבית. תאריכים של ספרים שכבר אצלו יימחקו.";
}

async function savePerson(sameOk = false) {
  const fields = Object.fromEntries(FIELDS.map((f) => [f, input(f).value.replace(/\s+/g, " ").trim()]));
  const value: Record<string, string | boolean> = { ...fields, unlimited: input("unlimited").checked };
  if (!value.family && !value.first_name) {
    $("personError").textContent = "חסר שם.";
    return input("family").focus();
  }
  if (busy) return;
  busy = true;
  const res = await desk.call<{ same?: boolean; unchanged?: boolean }>("save_person", {
    p_id: editing?.id ?? null,
    p_stamp: seen,
    p_person: value,
    p_same_ok: sameOk,
  });
  busy = false;
  if (!res) return;
  if (res.same) {
    if (await ask("כבר יש בקבוצה הזאת אדם בשם הזה. לשמור בכל זאת?", { yes: "שמירה" })) await savePerson(true);
    return;
  }
  dialog().close();
  desk.toast(res.unchanged ? "לא היה שינוי" : "נשמר");
  if (!res.unchanged) void changed();
}

async function changed() {
  dispatchEvent(new Event("loans")); // return dates may have been cleared
  await Promise.all([loadPeople(), desk.refresh()]);
}

async function setGroupFree(box: HTMLInputElement) {
  const group = groups.find((g) => g.id === Number(box.closest<HTMLElement>("[data-group]")!.dataset.group))!;
  const on = box.checked;
  const body = on
    ? "לכל מי שבקבוצה לא יהיו תאריך החזרה וכמות מרבית. תאריכים של ספרים שכבר אצלם יימחקו. אפשר לבטל ביומן."
    : "השאלות חדשות יקבלו תאריך החזרה לפי הכללים. ספרים שכבר אצלם יישארו בלי תאריך.";
  const question = on ? `לסמן את "${group.name}" ללא הגבלה?` : `להחזיר את ההגבלה לקבוצה "${group.name}"?`;
  box.disabled = true;
  const sure = await ask(question, { body, yes: on ? "ללא הגבלה" : "החזרת ההגבלה" });
  const res = sure && (await desk.call("set_group_unlimited", { p_id: group.id, p_on: on }));
  box.disabled = false;
  if (!res) return void (box.checked = !on);
  desk.toast("נשמר");
  await changed();
}

/** For the buttons that only ask and do. */
async function run(question: string, body: string, name: string, args: Record<string, unknown>, done: string) {
  if (busy || !(await ask(question, { body, yes: "הסרה", danger: true }))) return;
  busy = true;
  let res = await desk.call<{ loans?: number }>(name, args);
  if (res?.loans) {
    const still = res.loans === 1 ? "עדיין רשום כאן ספר מושאל אחד" : `עדיין רשומים כאן ${n(res.loans)} ספרים מושאלים`;
    res = (await ask(`${still}. להסיר בכל זאת?`, {
      body: "ההשאלות יישארו פתוחות ברשימת ההשאלות.",
      yes: "הסרה",
      danger: true,
    }))
      ? await desk.call(name, { ...args, p_loans_ok: true })
      : null;
  }
  busy = false;
  if (res) {
    dialog().close();
    desk.toast(done);
  }
  await changed();
}

async function saveGroup(id: number | null, name: string): Promise<boolean> {
  const args = { p_id: id, p_name: name.replace(/\s+/g, " ").trim() };
  let res = await desk.call<{ exists?: boolean; unchanged?: boolean }>("save_group", args);
  if (res?.exists) {
    if (id === null) {
      desk.toast("כבר יש קבוצה בשם הזה.");
      return false;
    }
    const other = byGroup(people).find((g) => g.name === args.p_name)?.people.length ?? 0;
    const body = `כבר יש קבוצה בשם "${args.p_name}" (${count(other)}).`;
    if (!(await ask("לאחד את שתי הקבוצות?", { body, yes: "איחוד" }))) return false;
    res = await desk.call("save_group", { ...args, p_merge: true });
  }
  if (!res) return false;
  desk.toast(res.unchanged ? "לא היה שינוי" : "נשמר");
  await changed();
  return true;
}

// ---- Excel

const line = (p: PersonRow | Person, extra = "") =>
  `<li><span>${e(listName(p))}<small>${e(groupLabel(p.group))}${extra ? `<br>${extra}` : ""}</small></span></li>`;

const listHtml = <T>(title: string, list: T[], item: (x: T) => string) =>
  list.length
    ? `<details><summary data-count="${n(list.length)}">${title}</summary><ul class="rows people-rows">${list
        .slice(0, LISTED)
        .map(item)
        .join(
          "",
        )}${list.length > LISTED ? `<li><small>ועוד ${n(list.length - LISTED)}</small></li>` : ""}</ul></details>`
    : "";

/** "שיעור: א ← ב" */
const differences = (from: Person, to: Person) =>
  PEOPLE_COLUMNS.filter(([, f]) => (from[f] || null) !== (to[f] || null))
    .map(([heading, f]) => `${e(heading)}: ${e(from[f] || "ריק")} ← ${e(to[f] || "ריק")}`)
    .join(", ");

async function previewImport(file: File) {
  const panel = $("peoplePanel");
  panel.hidden = false;
  panel.innerHTML = `<p class="muted">קורא את הקובץ…</p>`;
  const stop = (text: string) => (panel.innerHTML = `<p class="warn">${text}</p>`);
  let sheets: { rows: Cell[][] }[];
  try {
    sheets = await readExcel(file);
  } catch (err) {
    console.warn(err);
    return stop("לא הצלחתי לקרוא את הקובץ. צריך קובץ אקסל בסיומת xlsx.");
  }
  const parsed = sheets.map((s) => parsePeople(s.rows));
  const sheet = parsed.find((s) => !s.missing.length) ?? parsed[0];
  if (!sheet) return stop("הקובץ ריק.");
  if (sheet.missing.length) return stop(`חסרות בקובץ העמודות: ${e(sheet.missing.join(", "))}.`);
  if (!sheet.rows.length) return stop("אין בקובץ אנשים.");
  if (!(await loadPeople())) return (panel.hidden = true);

  const match = matchPeople(
    people,
    groups.map((g) => g.name),
    sheet,
  );
  const { added, changed: edits, moved, same, absent } = match;
  const total = added.length + edits.length + moved.length;
  panel.innerHTML = `
    <ul class="counts">
      <li>חדשים: <b>${n(added.length)}</b></li>
      <li>ישתנו: <b>${n(edits.length)}</b></li>
      <li>ללא שינוי: <b>${n(same)}</b></li>
    </ul>
    ${sheet.repeated ? `<p class="muted">${sheet.repeated === 1 ? "יש בקובץ שורה כפולה אחת, והיא תיובא" : `יש בקובץ ${n(sheet.repeated)} שורות כפולות, וכל אחת תיובא`} רק פעם אחת.</p>` : ""}
    ${
      moved.length
        ? `<fieldset class="moved"><legend>השם מוכר, אבל בקבוצה אחרת. סמנו את מי שהוא אותו אדם ועבר קבוצה. מי שלא יסומן יתווסף כאדם חדש.</legend>${moved
            .map(
              (
                m,
                i,
              ) => `<label class="check"><input type="checkbox" data-moved="${i}"${m.samePhone ? " checked" : ""} />
              <span>${e(listName(m.to))}<small>${e(groupLabel(m.from.group))} ← ${e(groupLabel(m.to.group))}${m.samePhone ? " · אותו טלפון" : ""}</small></span></label>`,
            )
            .join("")}</fieldset>`
        : ""
    }
    ${listHtml("מי יתווסף", added, (p) => line(p))}
    ${listHtml("מה ישתנה", edits, (c) => line(c.to, differences(c.from, c.to)))}
    ${listHtml("אותו שם פעמיים באותה קבוצה, עם טלפון שונה. כדאי לבדוק", sheet.alike, (p) => line(p, p.phone ? `<bdi dir="ltr">${e(p.phone)}</bdi>` : "בלי טלפון"))}
    ${listHtml("לא נמצאים בקובץ, ויישארו כמו שהם", absent, (p) => line(p))}
    <div class="actions">
      ${total ? `<button type="button" class="btn primary" id="runPeople">ייבוא ${count(total)}</button>` : "<p>הרשימה זהה. אין מה לייבא.</p>"}
      <button type="button" class="btn" id="closePeople">סגירה</button>
    </div>`;
  $("closePeople").addEventListener("click", () => (panel.hidden = true));
  panel.scrollIntoView({ block: "nearest" });
  const seen = stamp;
  const button = document.getElementById("runPeople") as HTMLButtonElement | null;
  button?.addEventListener("click", async () => {
    if (busy) return;
    busy = button.disabled = true;
    const isSame = (i: number) => panel.querySelector<HTMLInputElement>(`[data-moved="${i}"]`)!.checked;
    const rows: (PersonRow & { id?: number })[] = [
      ...added,
      ...edits.map((c) => ({ ...c.to, phone: c.to.phone ?? null })),
      ...moved.map((m, i) => (isSame(i) ? { ...m.to, phone: m.to.phone ?? null } : m.row)),
    ];
    const res = await desk.call<{ added: number; changed: number }>("import_people", {
      p_stamp: seen,
      p_rows: rows,
      p_file: file.name,
    });
    busy = button.disabled = false;
    if (!res) return;
    panel.hidden = true;
    desk.toast(`הייבוא הושלם. נוספו: ${n(res.added)}, עודכנו: ${n(res.changed)}`);
    await changed();
  });
}

export function initPeople(host: Desk) {
  desk = host;
  $("personSearch").addEventListener("input", search);
  $("findPerson").addEventListener("submit", (ev) => ev.preventDefault());
  $("newPerson").addEventListener("click", (ev) => void working(ev.currentTarget as Element, () => openPerson(null)));
  $("newGroup").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const field = $("newGroup").querySelector("input")!;
    void working(ev.submitter, async () => {
      if (await saveGroup(null, field.value)) field.value = "";
    });
  });
  const file = $<HTMLInputElement>("peopleFile");
  file.addEventListener("change", () => {
    const chosen = file.files?.[0];
    file.value = "";
    if (chosen) void previewImport(chosen);
  });
  $("exportPeople").addEventListener("click", () => {
    const sorted = byGroup(people).flatMap((g) => g.people);
    saveExcel("רשימת אנשים", [
      { sheet: "אנשים", rows: toPeopleSheet(sorted), widths: PEOPLE_COLUMNS.map(([, , width]) => width) },
    ]).catch((err: unknown) => {
      console.error(err);
      desk.toast("הפעולה נכשלה. נסו שוב.");
    });
  });

  $("peopleCard").addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement;
    const person = target.closest<HTMLElement>("[data-person]");
    if (person) return void openPerson(Number(person.dataset.person));
    if (!target.closest("[data-remove-group]")) return;
    const group = groups.find((g) => g.id === Number(target.closest<HTMLElement>("[data-group]")!.dataset.group))!;
    const inside = people.filter((p) => p.group === group.name).length;
    const also = inside ? `${count(inside)} יוסרו יחד איתה. ` : "";
    void run(
      `להסיר את הקבוצה "${group.name}"?`,
      `${also}אפשר לבטל ביומן הפעולות.`,
      "remove_group",
      { p_id: group.id, p_count: inside },
      "הקבוצה הוסרה",
    );
  });
  $("peopleGroups").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const f = ev.target as HTMLFormElement;
    const id = Number(f.closest<HTMLElement>("[data-group]")!.dataset.group);
    void working(ev.submitter, () => saveGroup(id, f.querySelector("input")!.value));
  });

  $("peopleGroups").addEventListener("change", (ev) => {
    const box = ev.target as HTMLInputElement;
    if (box.matches("[data-group-free]")) void setGroupFree(box);
  });
  input("group").addEventListener("input", showGroupNote);

  form().addEventListener("submit", (ev) => {
    ev.preventDefault();
    void working(ev.submitter, () => savePerson());
  });
  form().addEventListener("input", () => ($("personError").textContent = ""));
  $("closePerson").addEventListener("click", async () => (await leave()) && dialog().close());
  $("removePerson").addEventListener("click", () => {
    const who = editing!;
    const question = `להסיר את ${fullName(who)} מהרשימה?`;
    void run(question, "אפשר לבטל ביומן הפעולות.", "remove_person", { p_id: who.id }, "האדם הוסר");
  });
  $("personHistory").addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-return-person]");
    if (!button || !editing) return;
    const who = { id: editing.id, name: fullName(editing) };
    void working(button, async () => {
      await returnAll(desk, Number(button.dataset.count), who);
      await refillHistory();
      dispatchEvent(new Event("loans"));
      void desk.refresh();
    });
  });
  dialog().addEventListener("cancel", async (ev) => {
    ev.preventDefault();
    if (await leave()) dialog().close();
  });
}
