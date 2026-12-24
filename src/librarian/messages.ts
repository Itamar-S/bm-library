// Writing to people: everyone, or any groups and people together; and what was sent, with who read it.

import { STORE } from "../config";
import { isOperator } from "../lib/access";
import { ask, foldAway, working } from "../lib/ask";
import { hebrewDateTime } from "../lib/hebrew-date";
import { sentBy } from "../lib/inquiries";
import {
  byGroup,
  findPeople,
  fullName,
  groupLabel,
  groupMatches,
  HEAVY,
  LATE,
  listName,
  type Person,
} from "../lib/people";
import { escapeHtml as e } from "../lib/text";
import type { Desk } from "./catalog";
import { fill, goTo, setStatus, showFirst } from "./parts";
import { peopleNow } from "./people";

interface Sent {
  id: number;
  body: string;
  label: string;
  signature?: string | null;
  everyone: boolean;
  sent_at: string;
  total: number;
  read: number;
}
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const n = (x: number) => x.toLocaleString("he");
const SHOWN = 12;
const count = (x: number) => (x === 1 ? "איש אחד" : `${n(x)} אנשים`);

let desk: Desk;
let sent: Sent[] = [];
/** Groups by key: "late", "heavy", or "=" and the name of the group ("=" alone: people without one) */
const groups = new Set<string>();
const chosen = new Set<number>();
let reminders: Record<"late" | "heavy", Set<number>> = { late: new Set(), heavy: new Set() };
let reloadLoans: () => Promise<void>;
let busy = false;
let answer = "";

const form = () => $<HTMLFormElement>("messageForm");
const mode = () => (form().elements.namedItem("to") as RadioNodeList).value as "all" | "some";
const sign = () => $<HTMLInputElement>("messageSign");
/** The last signature is kept on this device, apart for the librarian and for whoever runs the site */
const signKey = () => `${STORE}.signature${isOperator() ? ".operator" : ""}`;
const showFrom = () => ($("messageFrom").textContent = `בהודעה יופיע: ${sentBy(isOperator(), sign().value)}`);
function fillSignature() {
  try {
    sign().value ||= localStorage.getItem(signKey()) ?? "";
  } catch {
    // not kept
  }
  showFrom();
}
const body = () => $<HTMLTextAreaElement>("messageBody");

export async function loadMessages() {
  if (!answer) fillSignature();
  const res = await desk.call<{ rows: Sent[] }>("librarian_messages");
  if (!res) return;
  const now = JSON.stringify(res.rows);
  if (now === answer) return;
  answer = now;
  sent = res.rows;
  setStatus("messages", sent.length ? `נשלחו ${n(sent.length)}` : "כתיבה לאנשים");
  fill(
    $("sentList"),
    sent
      .map(
        (m) => `<li><p>${e(m.body)}</p>
        <small>אל ${e(m.label)}${m.signature ? ` · בחתימת ${e(m.signature)}` : ""} · ${e(hebrewDateTime(new Date(m.sent_at)))}</small>
        <details data-message="${m.id}"><summary>קראו ${n(m.read)} מתוך ${n(m.total)}</summary><p class="muted">טוען…</p></details>
        <button type="button" class="btn small" data-remove-message="${m.id}">מחיקה</button></li>`,
      )
      .join("") || `<li class="muted">עוד לא נשלחו הודעות.</li>`,
  );
  showFirst($("sentList"), 5);
}

/** Who is late or over the amount now, from the loans. */
export function setReminders(late: { id: number }[], heavy: { id: number }[]) {
  const ids = (list: { id: number }[]) => new Set(list.map((p) => p.id));
  reminders = { late: ids(late), heavy: ids(heavy) };
  showPicker();
}

/** Opens the form for one person, or for everyone who is late or over the amount, with a text to start from. */
export function writeTo(to: "late" | "heavy" | number, text: string) {
  groups.clear();
  chosen.clear();
  if (typeof to === "string") groups.add(to);
  else if (peopleNow().some((p) => p.id === to)) chosen.add(to);
  // Someone who was removed from the list can still have a loan, but receives nothing
  if (typeof to === "number" ? !chosen.size : members(to).length < reminders[to].size)
    desk.toast("מי שהוסר מרשימת האנשים לא יקבל את ההודעה.");
  (form().querySelector('[value="some"]') as HTMLInputElement).checked = true;
  if (!body().value.trim() || body().dataset.filled === body().value) {
    body().value = text;
    body().dataset.filled = text;
  }
  showPicker();
  goTo("messages", body());
}

// ---- Whom to

const labelOf = (key: string) => (key === "late" ? LATE : key === "heavy" ? HEAVY : groupLabel(key.slice(1) || null));
const belongsTo = (p: Person, key: string) =>
  key === "late" || key === "heavy" ? reminders[key].has(p.id) : (p.group ?? "") === key.slice(1);
const members = (key: string) => peopleNow().filter((p) => belongsTo(p, key));

/** Every group there is to choose from, those that follow from the loans first. */
const allGroups = () => ["late", "heavy", ...byGroup(peopleNow()).map((g) => `=${g.name ?? ""}`)];

function showTo() {
  $("messagePeople").hidden = mode() !== "some";
  const chip = (kind: string, value: string | number, text: string) =>
    `<button type="button" class="chosen" data-drop-${kind}="${e(value)}" aria-label="הסרת ${e(text)}">${e(text)} ×</button>`;
  const people = peopleNow().filter((p) => chosen.has(p.id));
  $("chosenPeople").innerHTML =
    [...groups].map((g) => chip("group", g, `${labelOf(g)} (${n(members(g).length)})`)).join("") +
    people.map((p) => chip("person", p.id, fullName(p))).join("");
  const to = recipients();
  $("messageTo").textContent = to.ids.length
    ? `יישלח אל ${count(to.ids.length)}.`
    : mode() === "some" && groups.size
      ? "אין כרגע אף אחד בקבוצה הזאת."
      : "";
}

const personHtml = (p: Person, withGroup: boolean) => {
  const inGroup = [...groups].some((g) => belongsTo(p, g));
  return `<li><label class="check"><input type="checkbox" data-person="${p.id}"${inGroup || chosen.has(p.id) ? " checked" : ""}${inGroup ? " disabled" : ""} /><span>${e(listName(p))}${withGroup ? `<small>${e(groupLabel(p.group))}</small>` : ""}</span></label></li>`;
};

function groupHtml(key: string, open: boolean) {
  const people = members(key).toSorted((a, b) => listName(a).localeCompare(listName(b), "he"));
  return `<li class="pick-group"><label class="check"><input type="checkbox" data-group="${e(key)}" aria-label="כל ${e(labelOf(key))}"${groups.has(key) ? " checked" : ""} /></label>
    <details data-key="${e(key)}"${open ? " open" : ""}><summary>${e(labelOf(key))}<small>${n(people.length)}</small></summary><ul>${
      people.map((p) => personHtml(p, key === "late" || key === "heavy")).join("") ||
      `<li class="muted">אין כרגע אף אחד.</li>`
    }</ul></details></li>`;
}

function showPicker() {
  if (mode() === "all") return showTo();
  const box = $("messageFound");
  for (const g of groups) if (!allGroups().includes(g)) groups.delete(g); // renamed or removed meanwhile
  const query = $<HTMLInputElement>("messageSearch").value;
  const open = new Set([...box.querySelectorAll<HTMLElement>("details[open]")].map((d) => d.dataset.key));
  const searching = !!query.trim();
  const found = searching ? findPeople(peopleNow(), query) : [];
  const keys = allGroups().filter((g) => !searching || groupMatches(labelOf(g), query));
  const html =
    keys.map((g) => groupHtml(g, open.has(g))).join("") +
    found
      .slice(0, SHOWN)
      .map((p) => personHtml(p, true))
      .join("") +
    (found.length > SHOWN ? `<li class="muted">הקלידו עוד אות כדי לצמצם.</li>` : "");
  box.innerHTML = `<ul>${html || `<li class="muted">לא נמצאו שם או קבוצה כאלה.</li>`}</ul>`;
  showTo();
}

interface To {
  ids: number[];
  label: string;
  everyone?: boolean;
  /** for each person who was not chosen by name: the groups it reaches them through */
  via: Record<number, string>;
}

function recipients(): To {
  if (mode() === "all") return { ids: peopleNow().map((p) => p.id), label: "כולם", everyone: true, via: {} };
  const named = peopleNow().filter((p) => chosen.has(p.id));
  const through = new Map<number, string[]>();
  for (const g of groups) for (const p of members(g)) through.set(p.id, [...(through.get(p.id) ?? []), labelOf(g)]);
  for (const p of named) through.delete(p.id);
  const names = named.map(fullName);
  return {
    ids: [...through.keys(), ...named.map((p) => p.id)],
    label: [
      ...[...groups].filter((g) => members(g).length).map(labelOf),
      ...(names.length > 3 ? [...names.slice(0, 3), `ועוד ${names.length - 3}`] : names),
    ].join(", "),
    via: Object.fromEntries([...through].map(([id, labels]) => [id, labels.join(", ").slice(0, 200)])),
  };
}

async function send() {
  if (busy) return;
  const error = $("messageError");
  const text = body().value.trim();
  if (mode() === "some" && (groups.has("late") || groups.has("heavy"))) {
    busy = true;
    await reloadLoans().finally(() => (busy = false)); // a book may have come back since the page was opened
  }
  const to = recipients();
  error.textContent = !to.ids.length ? "בחרו למי לשלוח." : !text ? "כתבו את ההודעה." : "";
  if (error.textContent) return;
  const who = to.ids.length === 1 && chosen.size ? to.label : `${count(to.ids.length)} (${to.label})`;
  if (!(await ask(`לשלוח את ההודעה אל ${who}?`, { yes: "שליחה" }))) return;
  busy = true;
  const res = await desk.call<{ count: number }>("send_message", {
    p_body: text,
    p_people: to.everyone ? null : `{${to.ids.join(",")}}`,
    p_label: to.label.slice(0, 200),
    p_via: to.via,
    p_signature: sign().value.trim() || null,
  });
  busy = false;
  if (!res) return;
  desk.toast(`ההודעה נשלחה אל ${count(res.count)}`);
  body().value = "";
  try {
    localStorage.setItem(signKey(), sign().value.trim());
  } catch {
    // not kept
  }
  groups.clear();
  chosen.clear();
  $<HTMLInputElement>("messageSearch").value = "";
  showPicker();
  void Promise.all([loadMessages(), desk.refresh()]);
}

// ---- What was sent

async function showReaders(box: HTMLDetailsElement) {
  const id = Number(box.dataset.message);
  const m = sent.find((x) => x.id === id)!;
  type Reader = { name: string; read_at: string | null; deleted_at?: string | null };
  const res = await desk.call<{ rows: Reader[] }>("message_readers", { p_id: id });
  if (!res) return void (box.querySelector("p")!.textContent = "לא נטען. סגרו ופתחו שוב כדי לנסות.");
  const names = (rows: Reader[]) => rows.map((r) => e(r.name)).join(", ");
  const read = res.rows.filter((r) => r.read_at);
  const missed = res.rows.filter((r) => !r.read_at && r.deleted_at);
  const not = res.rows.filter((r) => !r.read_at && !r.deleted_at);
  const gone = read.filter((r) => r.deleted_at);
  box.querySelector("p")!.innerHTML = [
    read.length ? `<b>קראו:</b> ${names(read)}` : "אף אחד עוד לא קרא.",
    not.length ? `<b>עוד לא קראו:</b> ${names(not)}` : "",
    missed.length ? `<b>נמחקה בלי שנקראה אצל:</b> ${names(missed)}` : "",
    gone.length ? `<b>נמחקה אצל הנמען אחרי שנקראה:</b> ${names(gone)}` : "",
    m.everyone && read.length < m.total ? "בהודעה לכולם מוצגים רק מי שקראו או מחקו." : "",
  ]
    .filter(Boolean)
    .join("<br>");
}

async function remove(id: number) {
  const body = "היא תיעלם גם אצל מי שקיבל אותה. אפשר לבטל ביומן.";
  if (busy || !(await ask("למחוק את ההודעה?", { body, yes: "מחיקה", danger: true }))) return;
  busy = true;
  const res = await desk.call("remove_message", { p_id: id });
  busy = false;
  if (res) {
    desk.toast("ההודעה נמחקה");
    await foldAway($("sentList").querySelector(`[data-remove-message="${id}"]`)?.closest("li"));
  }
  void Promise.all([loadMessages(), desk.refresh()]);
}

export function initMessages(host: Desk, loans: () => Promise<void>) {
  desk = host;
  reloadLoans = loans;
  addEventListener("people", showPicker);
  form().addEventListener("submit", (ev) => {
    ev.preventDefault();
    void working(ev.submitter, send);
  });
  form().addEventListener("change", (ev) => {
    const box = ev.target as HTMLInputElement;
    const { group, person } = box.dataset;
    if (box.name === "to") return showPicker();
    if (group === undefined && !person) return;
    if (group !== undefined) groups[box.checked ? "add" : "delete"](group);
    else chosen[box.checked ? "add" : "delete"](Number(person));
    const which = group !== undefined ? `[data-group="${CSS.escape(group)}"]` : `[data-person="${person}"]`;
    showPicker();
    $("messageFound").querySelector<HTMLInputElement>(which)?.focus({ preventScroll: true });
  });
  sign().addEventListener("input", showFrom);
  form().addEventListener("input", () => ($("messageError").textContent = ""));
  $("messageSearch").addEventListener("input", showPicker);
  // Enter in the search picks the first one found instead of sending
  $("messageSearch").addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    const search = ev.target as HTMLInputElement;
    if (!search.value.trim()) return;
    $("messageFound").querySelector<HTMLInputElement>("input:not(:checked)")?.click();
    search.value = "";
    showPicker();
    search.focus();
  });
  $("chosenPeople").addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest<HTMLElement>("button");
    if (!button) return;
    if (button.dataset.dropGroup !== undefined) groups.delete(button.dataset.dropGroup);
    else chosen.delete(Number(button.dataset.dropPerson));
    showPicker();
  });
  $("sentList").addEventListener(
    "toggle",
    (ev) => {
      const box = ev.target as HTMLDetailsElement;
      if (box.open) void showReaders(box);
    },
    true,
  );
  $("sentList").addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest<HTMLElement>("[data-remove-message]");
    if (button) void working(button, () => remove(Number(button.dataset.removeMessage)));
  });
}
