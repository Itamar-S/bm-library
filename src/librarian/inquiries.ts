// What people wrote: to the librarian, in the messages part, and to whoever runs the site, in its own part.
// The two lists work the same way, and an inquiry can be passed from one to the other.

import { ask, askText, foldAway, working } from "../lib/ask";
import { hebrewDateTime } from "../lib/hebrew-date";
import { TOPICS, whoIn, type Answer, type DeskName, type Topic } from "../lib/inquiries";
import { groupLabel } from "../lib/people";
import { escapeHtml as e } from "../lib/text";
import type { Desk } from "./catalog";
import { setBadge, showFirst } from "./parts";

interface Inquiry {
  id: number;
  person_id: number;
  name: string;
  group: string | null;
  topic: Topic;
  site: boolean;
  body: string;
  /** about the site: the device it was written on */
  info: string;
  sent_at: string;
  done_at: string | null;
  /** whoever wrote it deleted it from their own list */
  hidden: boolean;
  answers: Answer[];
}

const PART: Record<DeskName, string> = { library: "messages", site: "site" };
const boxes = [...document.querySelectorAll<HTMLElement>("[data-desk]")];
const when = (iso: string) => e(hebrewDateTime(new Date(iso)));

let desk: Desk;
let answer = "";
let loaded = false;

for (const box of boxes)
  box.innerHTML = `<h2>${box.dataset.desk === "site" ? "פניות אל מפעיל האתר" : "פניות אל הספרן"}</h2>
    <ul class="sent" data-list="open"></ul>
    <details class="fold" data-done-fold hidden><summary>פניות שטופלו<small></small></summary>
      <ul class="sent" data-list="done"></ul></details>`;

/** A place to write in, folded until its button is pressed. `key` tells it apart while the list is drawn again. */
const formHtml = (key: string, label: string, yes: string, note: string, text = "") =>
  `<form class="answer" data-form="${key}" novalidate hidden>
      <label>${label}<textarea rows="3" maxlength="1500">${e(text)}</textarea></label>
      <p class="form-error" role="alert"></p>
      <div class="actions"><button type="submit" class="btn primary">${yes}</button><span class="muted">${note}</span></div>
    </form>`;

const answerHtml = (q: Inquiry, a: Answer) => `<li><p>${e(a.body)}</p>
    <small><b>${whoIn(a.site)}</b> · ${when(a.at)}${a.edited_at ? ` · נערכה ${when(a.edited_at)}` : ""} · ${a.read_at ? "נקראה" : "עוד לא נקראה"}</small>
    <button type="button" class="btn small quiet" data-open="edit:${a.id}">עריכת התשובה</button>
    ${formHtml(`edit:${a.id}`, "התשובה", "שמירת התשובה", `תסומן "נערכה" ותופיע אצל ${e(q.name)} כחדשה.`, a.body)}</li>`;

function rowHtml(q: Inquiry): string {
  const more = q.answers.length > 0;
  const other: DeskName = q.site ? "library" : "site";
  const button = (what: string, label: string, quiet = false) =>
    `<button type="button" class="btn small${quiet ? " quiet" : ""}" ${what}>${label}</button>`;
  return `<li data-inquiry="${q.id}"><p>${e(q.body)}</p>
    <small><b>${e(q.name)}</b> (${e(groupLabel(q.group))}) · ${e(TOPICS[q.topic])} · ${when(q.sent_at)}</small>
    ${q.info ? `<small class="device">${e(q.info)}</small>` : ""}
    ${more ? `<ul class="replies">${q.answers.map((a) => answerHtml(q, a)).join("")}</ul>` : ""}
    ${q.done_at && !more ? `<p class="answered">טופלה בלי מענה.</p>` : ""}
    ${q.hidden ? `<p class="answered">נמחקה מהרשימה של ${e(q.name)}. תשובה נוספת תחזיר אותה לשם.</p>` : ""}
    <div class="actions">${button('data-open="answer"', more ? "הוספת תשובה" : "מענה")}
      ${q.done_at ? button("data-reopen", "החזרה לפניות הפתוחות") : button("data-done", more ? "טופל" : "טופל, בלי מענה")}
      ${button(`data-move="${other}"`, `העברה אל ${whoIn(!q.site)}`)}
      ${button("data-delete", "מחיקה", true)}</div>
    ${formHtml("answer", more ? "תשובה נוספת" : "המענה", "שליחת המענה", `יופיע אצל ${e(q.name)} ב"הפניות שלי".`)}</li>`;
}

function draw(box: HTMLElement, rows: Inquiry[]) {
  const [open, done] = ["open", "done"].map((l) => box.querySelector<HTMLElement>(`[data-list="${l}"]`)!) as [
    HTMLElement,
    HTMLElement,
  ];
  // What is being written stays when another inquiry arrives
  const typed = [...box.querySelectorAll<HTMLElement>("form:not([hidden])")].map((f) => ({
    id: f.closest<HTMLElement>("[data-inquiry]")!.dataset.inquiry!,
    key: f.dataset.form!,
    text: f.querySelector("textarea")!.value,
  }));
  const waiting = rows.filter((q) => !q.done_at);
  const closed = rows.filter((q) => q.done_at);
  open.innerHTML = waiting.map(rowHtml).join("") || `<li class="muted">אין פניות שמחכות.</li>`;
  done.innerHTML = closed.map(rowHtml).join("");
  for (const { id, key, text } of typed) {
    const form = box.querySelector<HTMLElement>(`[data-inquiry="${id}"] [data-form="${key}"]`);
    if (!form) continue;
    form.hidden = false;
    form.querySelector("textarea")!.value = text;
  }
  const fold = box.querySelector<HTMLElement>("[data-done-fold]")!;
  fold.hidden = !closed.length;
  fold.querySelector("small")!.textContent = closed.length.toLocaleString("he");
  showFirst(open, 5);
  showFirst(done, 5);
  setBadge(PART[box.dataset.desk as DeskName], waiting.length, "new");
}

export async function loadInquiries() {
  const res = await desk.call<{ rows: Inquiry[] }>("librarian_inquiries");
  if (!res) {
    if (!loaded)
      for (const box of boxes)
        box.querySelector('[data-list="open"]')!.innerHTML =
          `<li class="muted">לא נטען. רעננו את הדף כדי לנסות שוב.</li>`;
    return;
  }
  loaded = true;
  const now = JSON.stringify(res.rows);
  if (now === answer) return;
  answer = now;
  for (const box of boxes)
    draw(
      box,
      res.rows.filter((q) => q.site === (box.dataset.desk === "site")),
    );
}

const rowOf = (el: Element) => el.closest<HTMLElement>("[data-inquiry]")!;
const idOf = (el: Element) => Number(rowOf(el).dataset.inquiry);

/** Runs it, folds the row away when it leaves this list, and asks for the lists again. */
async function run(row: HTMLElement | null, name: string, args: Record<string, unknown>, done: string) {
  const res = await desk.call(name, args);
  if (res) {
    if (done) desk.toast(done);
    await foldAway(row);
  }
  answer = ""; // also after a failure: the inquiry may have changed meanwhile
  await Promise.all([loadInquiries(), desk.refresh()]);
  return !!res;
}

async function onButton(button: HTMLElement) {
  const row = rowOf(button);
  const p_id = idOf(button);
  if (button.matches("[data-done]")) {
    const answered = !!row.querySelector(".replies");
    const body = answered ? "לא תישלח תשובה נוספת." : "לא תישלח תשובה למי שפנה.";
    if (await ask("לסמן שהפנייה טופלה?", { body, yes: "טופל" }))
      await run(row, "set_inquiry_done", { p_id, p_done: true }, "");
  } else if (button.matches("[data-reopen]")) {
    await run(row, "set_inquiry_done", { p_id, p_done: false }, "הפנייה חזרה לפניות הפתוחות");
  } else if (button.matches("[data-move]")) {
    const site = button.dataset.move === "site";
    await run(row, "move_inquiry", { p_id, p_site: site }, `הפנייה הועברה אל ${whoIn(site)}`);
  } else {
    const note = await askText("למחוק את הפנייה?", {
      body: `אצל מי שפנה יופיע "נמחקה על ידי ${whoIn(button.closest<HTMLElement>("[data-desk]")!.dataset.desk === "site")}". אפשר לבטל ביומן הפעולות.`,
      label: "סיבה (רשות)",
      max: 300,
      yes: "מחיקה",
      danger: true,
    });
    if (note !== null) await run(row, "remove_inquiry", { p_id, p_note: note }, "הפנייה נמחקה");
  }
}

async function send(form: HTMLFormElement) {
  const p_body = form.querySelector("textarea")!.value.trim();
  if (!p_body) return void (form.querySelector(".form-error")!.textContent = "כתבו את התשובה.");
  const edited = /^edit:(\d+)$/.exec(form.dataset.form!)?.[1];
  const row = rowOf(form);
  const res = edited
    ? await desk.call<{ unchanged?: boolean }>("edit_answer", { p_id: Number(edited), p_body })
    : await desk.call<{ unchanged?: boolean }>("answer_inquiry", { p_id: idOf(form), p_body });
  if (res) {
    desk.toast(res.unchanged ? "לא היה שינוי" : edited ? "התשובה נשמרה" : "המענה נשלח");
    form.hidden = true; // or it would be kept as something still being written
    if (!edited && row.closest('[data-list="open"]')) await foldAway(row);
  }
  answer = "";
  await Promise.all([loadInquiries(), desk.refresh()]);
}

export function initInquiries(host: Desk) {
  desk = host;
  for (const box of boxes) {
    box.addEventListener("click", (ev) => {
      const button = (ev.target as HTMLElement).closest<HTMLElement>(
        "[data-open], [data-done], [data-reopen], [data-move], [data-delete]",
      );
      if (!button) return;
      if (!button.dataset.open) return void working(button, () => onButton(button));
      const form = rowOf(button).querySelector<HTMLElement>(`[data-form="${button.dataset.open}"]`)!;
      form.hidden = !form.hidden;
      if (!form.hidden) form.querySelector("textarea")!.focus();
    });
    box.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void working(ev.submitter, () => send(ev.target as HTMLFormElement));
    });
    box.addEventListener("input", (ev) => {
      (ev.target as Element).closest("form")!.querySelector(".form-error")!.textContent = "";
    });
  }
}
