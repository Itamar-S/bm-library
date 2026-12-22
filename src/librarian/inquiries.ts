// What people wrote to the librarian: what waits, answering it, and what was dealt with.

import { TOPICS, type Topic } from "../lib/about";
import { ask, foldAway, working } from "../lib/ask";
import { hebrewDateTime } from "../lib/hebrew-date";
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
  body: string;
  sent_at: string;
  answer: string | null;
  done_at: string | null;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const when = (iso: string) => e(hebrewDateTime(new Date(iso)));

let desk: Desk;
let answer = "";
let loaded = false;
/** Loads the sent messages again after an answer went out as one */
let reloadSent: () => Promise<void>;

const about = (q: Inquiry) =>
  `<p>${e(q.body)}</p><small><b>${e(q.name)}</b> (${e(groupLabel(q.group))}) · ${e(TOPICS[q.topic])} · ${when(q.sent_at)}</small>`;

const openHtml = (q: Inquiry) => `<li data-inquiry="${q.id}">${about(q)}
    <div class="actions"><button type="button" class="btn small" data-answer>מענה</button>
      <button type="button" class="btn small" data-done>טופל, בלי מענה</button></div>
    <form class="answer" novalidate hidden>
      <label>המענה<textarea rows="3" maxlength="1500"></textarea></label>
      <p class="form-error" role="alert"></p>
      <div class="actions"><button type="submit" class="btn primary">שליחת המענה</button>
        <span class="muted">יגיע אל ${e(q.name)} ב"הודעות".</span></div>
    </form></li>`;

const doneHtml = (q: Inquiry) => `<li data-inquiry="${q.id}">${about(q)}
    ${q.answer ? `<p class="answered"><b>המענה:</b> ${e(q.answer)}</p>` : ""}
    <button type="button" class="btn small" data-reopen>החזרה לפניות הפתוחות</button></li>`;

export async function loadInquiries() {
  const res = await desk.call<{ rows: Inquiry[] }>("librarian_inquiries");
  if (!res) {
    if (!loaded) $("inquiryList").innerHTML = `<li class="muted">לא נטען. רעננו את הדף כדי לנסות שוב.</li>`;
    return;
  }
  loaded = true;
  const now = JSON.stringify(res.rows);
  if (now === answer) return;
  answer = now;
  const waiting = res.rows.filter((q) => !q.done_at);
  const done = res.rows.filter((q) => q.done_at);
  // An answer that is being written stays when another inquiry arrives
  const typed = new Map(
    [...$("inquiryList").querySelectorAll<HTMLElement>("form:not([hidden])")].map((f) => [
      f.closest<HTMLElement>("[data-inquiry]")!.dataset.inquiry!,
      f.querySelector("textarea")!.value,
    ]),
  );
  $("inquiryList").innerHTML = waiting.map(openHtml).join("") || `<li class="muted">אין פניות שמחכות.</li>`;
  for (const [id, text] of typed) {
    const form = $("inquiryList").querySelector<HTMLElement>(`[data-inquiry="${id}"] form`);
    if (!form) continue;
    form.hidden = false;
    form.querySelector("textarea")!.value = text;
  }
  $("doneInquiries").hidden = !done.length;
  $("doneCount").textContent = done.length.toLocaleString("he");
  $("doneList").innerHTML = done.map(doneHtml).join("");
  showFirst($("inquiryList"), 5);
  showFirst($("doneList"), 5);
  setBadge("messages", waiting.length, "new");
}

const idOf = (el: Element) => Number(el.closest<HTMLElement>("[data-inquiry]")!.dataset.inquiry);

async function setDone(button: HTMLElement, done: boolean) {
  if (done && !(await ask("לסמן שהפנייה טופלה?", { body: "לא תישלח תשובה למי שפנה.", yes: "טופל" }))) return;
  if (!(await desk.call("set_inquiry_done", { p_id: idOf(button), p_done: done }))) return;
  await foldAway(button.closest("li"));
  await loadInquiries();
}

async function send(form: HTMLFormElement) {
  const text = form.querySelector("textarea")!.value.trim();
  if (!text) return void (form.querySelector(".form-error")!.textContent = "כתבו את המענה.");
  if (!(await desk.call("answer_inquiry", { p_id: idOf(form), p_body: text }))) return;
  desk.toast("המענה נשלח");
  await foldAway(form.closest("li"));
  await Promise.all([loadInquiries(), reloadSent(), desk.refresh()]);
}

export function initInquiries(host: Desk, sent: () => Promise<void>) {
  desk = host;
  reloadSent = sent;
  const box = $("inquiries");
  box.addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest<HTMLElement>("[data-answer], [data-done], [data-reopen]");
    if (!button) return;
    if (button.matches("[data-answer]")) {
      const form = button.closest("li")!.querySelector("form")!;
      form.hidden = !form.hidden;
      if (!form.hidden) form.querySelector("textarea")!.focus();
    } else void working(button, () => setDone(button, button.matches("[data-done]")));
  });
  box.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void working(ev.submitter, () => send(ev.target as HTMLFormElement));
  });
  box.addEventListener("input", (ev) => {
    (ev.target as Element).closest("form")!.querySelector(".form-error")!.textContent = "";
  });
}
