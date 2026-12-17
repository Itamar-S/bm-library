// Writing to people: everyone, a group, or chosen people; and what was sent, with who read it.

import { ask, foldAway, working } from "../lib/ask";
import { hebrewDateTime } from "../lib/hebrew-date";
import { byGroup, findPeople, fullName, groupLabel, listName, type Person } from "../lib/people";
import { escapeHtml as e } from "../lib/text";
import type { Desk } from "./catalog";
import { fill, goTo, setStatus, showFirst } from "./parts";
import { peopleNow } from "./people";

interface Sent {
  id: number;
  body: string;
  label: string;
  everyone: boolean;
  sent_at: string;
  total: number;
  read: number;
}
type Named = Pick<Person, "id" | "family" | "first_name">;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const n = (x: number) => x.toLocaleString("he");
const count = (x: number) => (x === 1 ? "איש אחד" : `${n(x)} אנשים`);

let desk: Desk;
let sent: Sent[] = [];
let chosen: Named[] = [];
/** What a list brought here is called ("המאחרים בהחזרה"), as long as nobody was added or removed. */
let listLabel = "";
let busy = false;
let answer = "";

const form = () => $<HTMLFormElement>("messageForm");
const mode = () => (form().elements.namedItem("to") as RadioNodeList).value as "all" | "group" | "people";
const group = () => $<HTMLSelectElement>("messageGroup").value;
const body = () => $<HTMLTextAreaElement>("messageBody");

export async function loadMessages() {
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
        <small>אל ${e(m.label)} · ${e(hebrewDateTime(new Date(m.sent_at)))}</small>
        <details data-message="${m.id}"><summary>קראו ${n(m.read)} מתוך ${n(m.total)}</summary><p class="muted">טוען…</p></details>
        <button type="button" class="btn small" data-remove-message="${m.id}">מחיקה</button></li>`,
      )
      .join("") || `<li class="muted">עוד לא נשלחו הודעות.</li>`,
  );
  showFirst($("sentList"), 5);
}

/** Opens the form with these people and a text to start from. */
export function writeTo(people: Named[], label: string, text: string) {
  // Someone who was removed from the list can still have a loan, but receives nothing
  const known = new Set(peopleNow().map((p) => p.id));
  chosen = people.filter((p) => known.has(p.id));
  if (chosen.length < people.length) desk.toast("מי שהוסר מרשימת האנשים לא יקבל את ההודעה.");
  listLabel = chosen.length > 1 ? label : "";
  (form().querySelector('[value="people"]') as HTMLInputElement).checked = true;
  if (!body().value.trim() || body().dataset.filled === body().value) {
    body().value = text;
    body().dataset.filled = text;
  }
  showTo();
  goTo("messages", body());
}

// ---- Whom to

function showTo() {
  $("messageGroupField").hidden = mode() !== "group";
  $("messagePeople").hidden = mode() !== "people";
  $("chosenPeople").innerHTML = chosen
    .map(
      (p) =>
        `<button type="button" class="chosen" data-unchoose="${p.id}" aria-label="הסרת ${e(fullName(p))}">${e(fullName(p))} ×</button>`,
    )
    .join("");
  const to = recipients();
  $("messageTo").textContent = to.ids.length ? `יישלח אל ${count(to.ids.length)}.` : "";
}

function showGroups() {
  const now = group();
  $("messageGroup").innerHTML = byGroup(peopleNow())
    .map((g) => `<option value="${e(g.name ?? "")}">${e(groupLabel(g.name))} (${n(g.people.length)})</option>`)
    .join("");
  if ([...$<HTMLSelectElement>("messageGroup").options].some((o) => o.value === now))
    $<HTMLSelectElement>("messageGroup").value = now;
  showTo();
}

function searchPeople() {
  const query = $<HTMLInputElement>("messageSearch").value;
  const ids = new Set(chosen.map((p) => p.id));
  $("messageFound").innerHTML = findPeople(peopleNow(), query)
    .filter((p) => !ids.has(p.id))
    .slice(0, 8)
    .map(
      (p) =>
        `<li><button type="button" data-choose="${p.id}"><span>${e(listName(p))}<small>${e(groupLabel(p.group))}</small></span></button></li>`,
    )
    .join("");
}

function recipients(): { ids: number[]; label: string; everyone?: boolean } {
  if (mode() === "all") return { ids: peopleNow().map((p) => p.id), label: "כולם", everyone: true };
  if (mode() === "group")
    return {
      ids: peopleNow()
        .filter((p) => (p.group ?? "") === group())
        .map((p) => p.id),
      label: groupLabel(group() || null),
    };
  const names = chosen.map(fullName);
  const label =
    listLabel || (names.length > 3 ? `${names.slice(0, 3).join(", ")} ועוד ${names.length - 3}` : names.join(", "));
  return { ids: chosen.map((p) => p.id), label };
}

async function send() {
  const error = $("messageError");
  const text = body().value.trim();
  const to = recipients();
  error.textContent = !to.ids.length ? "בחרו למי לשלוח." : !text ? "כתבו את ההודעה." : "";
  if (error.textContent || busy) return;
  const who = to.ids.length === 1 && !to.everyone ? to.label : `${count(to.ids.length)} (${to.label})`;
  if (!(await ask(`לשלוח את ההודעה אל ${who}?`, { yes: "שליחה" }))) return;
  busy = true;
  const res = await desk.call<{ count: number }>("send_message", {
    p_body: text,
    p_people: to.everyone ? null : `{${to.ids.join(",")}}`,
    p_label: to.label.slice(0, 200),
  });
  busy = false;
  if (!res) return;
  desk.toast(`ההודעה נשלחה אל ${count(res.count)}`);
  body().value = "";
  chosen = [];
  listLabel = "";
  showTo();
  void Promise.all([loadMessages(), desk.refresh()]);
}

// ---- What was sent

async function showReaders(box: HTMLDetailsElement) {
  const id = Number(box.dataset.message);
  const m = sent.find((x) => x.id === id)!;
  const res = await desk.call<{ rows: { name: string; read_at: string | null }[] }>("message_readers", { p_id: id });
  if (!res) return void (box.querySelector("p")!.textContent = "לא נטען. סגרו ופתחו שוב כדי לנסות.");
  const read = res.rows.filter((r) => r.read_at).map((r) => e(r.name));
  const not = res.rows.filter((r) => !r.read_at).map((r) => e(r.name));
  box.querySelector("p")!.innerHTML = [
    read.length ? `<b>קראו:</b> ${read.join(", ")}` : "אף אחד עוד לא קרא.",
    not.length ? `<b>עוד לא קראו:</b> ${not.join(", ")}` : "",
    m.everyone && read.length < m.total ? "בהודעה לכולם מוצגים רק מי שקראו." : "",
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

export function initMessages(host: Desk) {
  desk = host;
  addEventListener("people", showGroups);
  form().addEventListener("submit", (ev) => {
    ev.preventDefault();
    void working(ev.submitter, send);
  });
  form().addEventListener("change", showTo);
  form().addEventListener("input", () => ($("messageError").textContent = ""));
  $("messageSearch").addEventListener("input", searchPeople);
  // Enter in the search picks the first name instead of sending
  $("messageSearch").addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    $("messageFound").querySelector("button")?.click();
  });
  form().addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest<HTMLElement>("[data-choose], [data-unchoose]");
    if (!button) return;
    const { choose, unchoose } = button.dataset;
    if (choose) {
      chosen.push(peopleNow().find((p) => p.id === Number(choose))!);
      $<HTMLInputElement>("messageSearch").value = "";
      $("messageSearch").focus();
    } else chosen = chosen.filter((p) => p.id !== Number(unchoose));
    listLabel = "";
    searchPeople();
    showTo();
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
