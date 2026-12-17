// Referrals ("X ראה Y"): other names and spellings that the search follows by itself.

import { ask, waitingRows, working } from "../lib/ask";
import type { Referral } from "../lib/referrals";
import { rpc } from "../lib/rest";
import { escapeHtml as e, normalizeText } from "../lib/text";
import type { Desk } from "./catalog";
import { fill, showFirst } from "./parts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let desk: Desk;
let rows: Referral[] = [];
let editing: number | null = null;
let busy = false;

const form = () => $<HTMLFormElement>("referralForm");
const field = (name: string) => form().elements.namedItem(name) as HTMLInputElement;

export async function loadReferrals() {
  if (!rows.length) $("referralList").innerHTML = waitingRows(4);
  const res = await rpc<{ rows: Referral[] }>("referrals", { p_known: null }).catch(() => null);
  if (!res) {
    if (!rows.length) $("referralList").innerHTML = `<li class="muted">לא נטען. סגרו ופתחו שוב כדי לנסות.</li>`;
    return desk.toast("אין חיבור כרגע. בדקו את הרשת ונסו שוב.");
  }
  rows = res.rows;
  show();
}

function show() {
  const q = normalizeText($<HTMLInputElement>("referralSearch").value);
  const found = rows.filter((r) => normalizeText(`${r.word} ${r.target} ${r.title}`).includes(q));
  $("referralCount").textContent = rows.length ? `${rows.length.toLocaleString("he")} הפניות` : "";
  fill(
    $("referralList"),
    found
      .map(
        (
          r,
        ) => `<li><button type="button" data-referral="${r.id}"><span>${e(r.word)} ${r.kind === "word" ? "=" : "←"} ${e(r.target ?? r.title)}
          <small>${r.kind === "word" ? "שני כתיבים, בשני הכיוונים" : "שם אחר"}</small></span></button></li>`,
      )
      .join("") || `<li class="muted">אין הפניות כאלה.</li>`,
  );
  showFirst($("referralList"), 8);
}

function open(r: Referral | null) {
  editing = r?.id ?? null;
  form().reset();
  (form().elements.namedItem("kind") as RadioNodeList).value = r?.kind ?? "name";
  field("word").value = r?.word ?? "";
  field("target").value = r?.target ?? r?.title ?? "";
  $("referralTitle").textContent = r ? "עריכת הפניה" : "הפניה חדשה";
  $("removeReferral").hidden = $("cancelReferral").hidden = !r;
  if (r) field("word").focus();
}

async function act(name: string, args: Record<string, unknown>, done: string) {
  if (busy) return;
  busy = true;
  const res = await desk.call(name, args);
  busy = false;
  if (!res) return;
  desk.toast(done);
  open(null);
  void Promise.all([loadReferrals(), desk.refresh()]);
}

export function initReferrals(host: Desk) {
  desk = host;
  $("referralFold").addEventListener("toggle", () => {
    if ($<HTMLDetailsElement>("referralFold").open) void loadReferrals();
  });
  $("referralSearch").addEventListener("input", show);
  $("referralList").addEventListener("click", (ev) => {
    const id = (ev.target as HTMLElement).closest<HTMLElement>("[data-referral]")?.dataset.referral;
    const r = rows.find((x) => x.id === Number(id));
    if (r) open(r);
  });
  $("cancelReferral").addEventListener("click", () => open(null));
  $("removeReferral").addEventListener("click", async (ev) => {
    const id = editing;
    const button = ev.currentTarget as HTMLElement;
    if (id === null || !(await ask("להסיר את ההפניה?", { body: "אפשר לבטל ביומן.", yes: "הסרה", danger: true })))
      return;
    void working(button, () => act("remove_referral", { p_id: id }, "ההפניה הוסרה"));
  });
  form().addEventListener("submit", (ev) => {
    ev.preventDefault();
    const [word, target] = [field("word").value.trim(), field("target").value.trim()];
    if (!word || !target) return desk.toast("צריך למלא את שני השדות.");
    const kind = (form().elements.namedItem("kind") as RadioNodeList).value;
    const args = { p_id: editing, p_kind: kind, p_word: word, p_target: target };
    void working(ev.submitter, () => act("save_referral", args, "ההפניה נשמרה"));
  });
}
