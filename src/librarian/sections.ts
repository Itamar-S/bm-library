// The sections card: names, numbers, parts inside a sub-section, merging and splitting. Every button
// saves at once, as one action in the log that can be undone.

import { ask, working } from "../lib/ask";
import { errorText } from "../lib/access";
import { linkCatalog } from "../lib/catalog";
import { syncBooks, syncSections } from "../lib/data";
import {
  countBooks,
  DEFAULT_SECTIONS,
  mergeNext,
  putSub,
  removeSub,
  renameSection,
  splitSub,
  subRange,
  treeProblem,
  type SectionTree,
  type SubSection,
} from "../lib/sections";
import { escapeHtml as e, padCode } from "../lib/text";
import type { Desk } from "./catalog";
import { fill, setBadge, setStatus, showFirst } from "./parts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const books = (n: number) => (n === 1 ? "כותר אחד" : `${n.toLocaleString("he")} כותרים`);
const ltr = (s: string | number) => `<bdi dir="ltr">${e(s)}</bdi>`;
const NEW = "new";

let desk: Desk;
let tree: SectionTree = DEFAULT_SECTIONS;
let version: number | null = null;
let codes: string[] = [];
let section = 1;
let saving = false;

export const sectionTree = () => tree;
const current = () => tree.find((s) => s.n === section)!;

export async function loadSections() {
  await Promise.all([
    syncSections((now) => ({ tree, version } = now)),
    syncBooks((rows) => (codes = linkCatalog(rows).groups.map((g) => g.code))),
  ]).catch((err: unknown) => console.warn("sections:", err));
  show();
  dispatchEvent(new Event("sections"));
}

// ---- Showing

function partRow(start = "", name = ""): string {
  return `<div class="part">
    <input name="start" dir="ltr" inputmode="decimal" aria-label="מתחיל במספר" placeholder="מספר" value="${e(start)}" />
    <input name="part" aria-label="שם הטווח" placeholder="שם" maxlength="200" value="${e(name)}" />
    <button type="button" class="btn small" data-do="drop-part" aria-label="הסרת הטווח">הסרה</button>
  </div>`;
}

function formHtml(sub: SubSection | null, last: boolean): string {
  return `<form class="sub-form" data-from="${sub?.from ?? NEW}" novalidate>
    <label>שם<input name="name" maxlength="200" value="${e(sub?.name)}" /></label>
    <div class="numbers">
      <label>ממספר<input name="from" dir="ltr" inputmode="numeric" maxlength="3" value="${sub?.from ?? ""}" /></label>
      <label>עד מספר<input name="to" dir="ltr" inputmode="numeric" maxlength="3" value="${sub?.to ?? ""}" /></label>
    </div>
    <fieldset>
      <legend>חלוקה פנימית: כל טווח נמשך עד תחילת הבא אחריו</legend>
      <div class="parts">${(sub?.parts ?? []).map((p) => partRow(p.start, p.name)).join("")}</div>
    </fieldset>
    <p class="form-error" role="alert"></p>
    <div class="actions">
      <button type="submit" class="btn primary">שמירה</button>
      <button type="button" class="btn" data-do="add-part">הוספת טווח פנימי</button>
      ${sub && !last ? `<button type="button" class="btn" data-do="merge">מיזוג עם הבא</button>` : ""}
      ${sub && sub.to > sub.from ? `<button type="button" class="btn" data-do="split">פיצול למספרים</button>` : ""}
      ${sub ? `<button type="button" class="btn danger" data-do="remove">מחיקה</button>` : `<button type="button" class="btn" data-do="cancel">ביטול</button>`}
    </div>
  </form>`;
}

function show(open?: number) {
  const pick = $<HTMLSelectElement>("sectionPick");
  pick.innerHTML = tree
    .map((s) => `<option value="${s.n}"${s.n === section ? " selected" : ""}>${s.n} · ${e(s.name)}</option>`)
    .join("");
  $("sectionName").querySelector("input")!.value = current().name;
  const counts = countBooks(tree, codes);
  const { subs, loose } = counts.find((c) => c.section.n === section)!;
  const rows = [
    ...subs.map(({ sub, count, parts }, i) => ({
      at: sub.from,
      html: `<li><details data-sub="${sub.from}"${sub.from === open ? " open" : ""}>
        <summary>${ltr(subRange(sub))}<span>${e(sub.name)}${
          parts.length
            ? `<small>${parts.map((p) => `${ltr(p.start)} ${e(p.name)} (${p.count.toLocaleString("he")})`).join(" · ")}</small>`
            : ""
        }</span><small>${books(count)}</small></summary>
        ${formHtml(sub, i === subs.length - 1)}</details></li>`,
    })),
    ...loose.map(({ n, count }) => {
      const before = subs.findLast((s) => s.sub.to < n)?.sub;
      return {
        at: n,
        html: `<li class="loose">${ltr(n)}<span class="warn">לא משויך, ${books(count)}</span>
          <div class="actions">
            <button type="button" class="btn small" data-do="adopt" data-n="${n}">יצירת תת-מדור</button>
            ${before ? `<button type="button" class="btn small" data-do="extend" data-n="${n}" data-sub-from="${before.from}">צירוף אל "${e(before.name)}" (${ltr(subRange(before))})</button>` : ""}
          </div></li>`,
      };
    }),
  ];
  fill(
    $("subList"),
    rows
      .sort((a, b) => a.at - b.at)
      .map((r) => r.html)
      .join(""),
  );
  showFirst($("subList"), 12);
  $<HTMLButtonElement>("newSub").hidden = false;
  const unassigned = counts.reduce((sum, s) => sum + s.loose.length, 0);
  setStatus("sections", unassigned ? `${unassigned} מספרים לא משויכים` : `${tree.length} מדורים`);
  setBadge("sections", unassigned, "new");
}

/** A form for a sub-section that does not exist yet. */
function showNew(n?: number) {
  $("subList").querySelector("[data-from=new]")?.closest("li")!.remove();
  $("subList").insertAdjacentHTML("beforeend", `<li>${formHtml(null, true)}</li>`);
  $("newSub").hidden = true;
  const form = $("subList").querySelector<HTMLFormElement>("[data-from=new]")!;
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  if (n) field("from").value = field("to").value = String(n);
  field("name").focus();
  form.scrollIntoView({ block: "center" });
}

// ---- Changing

/** Saves a new tree. Returns what stops it, or null. */
async function save(next: SectionTree, note: string, open?: number): Promise<string | null> {
  const problem = treeProblem(next);
  if (problem) return problem;
  if (JSON.stringify(next) === JSON.stringify(tree)) return "לא היה שינוי.";
  if (version === null) return errorText();
  if (saving) return null;
  saving = true;
  const res = await desk.call<{ version: number }>("save_sections", {
    p_base: version,
    p_tree: next,
    p_note: note,
  });
  saving = false;
  if (!res) {
    // The reason was shown; another librarian's version may be newer than ours
    await loadSections();
    return null;
  }
  tree = next;
  version = res.version;
  show(open);
  desk.toast("נשמר");
  void desk.refresh();
  return null;
}

/** For the buttons that have no form to show a problem in. */
const change = async (next: SectionTree, note: string, open?: number) => {
  const problem = await save(next, note, open);
  if (problem) desk.toast(problem);
};

function readForm(form: HTMLFormElement): SubSection {
  const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement).value.trim();
  const parts = [...form.querySelectorAll(".part")]
    .map((row) => {
      const [start, name] = [...row.querySelectorAll("input")].map((x) => x.value.trim());
      return { start: padCode(start), name: name! };
    })
    .filter((p) => p.start || p.name);
  return { from: Number(value("from")), to: Number(value("to") || value("from")), name: value("name"), parts };
}

async function onSubmit(form: HTMLFormElement) {
  const sub = readForm(form);
  const from = form.dataset.from === NEW ? null : Number(form.dataset.from);
  const note = `${from === null ? "תת-מדור חדש" : "עריכת"} ${subRange(sub)} ${sub.name}`;
  const problem = await save(putSub(tree, section, from, sub), note);
  const error = form.querySelector(".form-error");
  if (problem && error) error.textContent = problem;
}

async function onButton(button: HTMLButtonElement) {
  const { do: action, n, subFrom } = button.dataset;
  const form = button.closest<HTMLFormElement>(".sub-form");
  if (action === "add-part") return form!.querySelector(".parts")!.insertAdjacentHTML("beforeend", partRow());
  if (action === "drop-part") return button.closest(".part")!.remove();
  if (action === "cancel") return show();
  if (action === "adopt") return showNew(Number(n));
  const subs = current().subs;
  if (action === "extend") {
    const sub = subs.find((s) => s.from === Number(subFrom))!;
    const next = { ...sub, to: Number(n) };
    return change(putSub(tree, section, sub.from, next), `צירוף ${n} אל ${subRange(sub)} ${sub.name}`);
  }
  const i = subs.findIndex((s) => s.from === Number(form!.dataset.from));
  const sub = subs[i]!;
  const name = `${subRange(sub)} ${sub.name}`;
  if (action === "merge") {
    const after = subs[i + 1]!;
    const gap = after.from - sub.to > 1 ? " גם המספרים שביניהם ייכללו בו." : "";
    const kept = after.name === sub.name ? "" : ` השם "${after.name}" יישאר כטווח פנימי.`;
    const body = `הטווח יהיה ${sub.from}-${after.to}.${gap}${kept}`;
    if (await ask(`למזג את ${name} עם ${subRange(after)} ${after.name}?`, { body, yes: "מיזוג" }))
      await change(mergeNext(tree, section, sub.from), `מיזוג ${name} עם ${subRange(after)}`, sub.from);
  } else if (action === "split") {
    if (await ask(`לפצל את ${name} כך שכל מספר יהיה תת-מדור נפרד?`, { yes: "פיצול" }))
      await change(splitSub(tree, section, sub.from), `פיצול ${name}`);
  } else if (action === "remove") {
    const body = "הספרים לא יימחקו, אבל יופיעו כלא משויכים.";
    if (await ask(`למחוק את תת-המדור ${name}?`, { body, yes: "מחיקה", danger: true }))
      await change(removeSub(tree, section, sub.from), `מחיקת ${name}`);
  }
}

export function initSections(host: Desk) {
  desk = host;
  $("sectionPick").addEventListener("change", (ev) => {
    section = Number((ev.target as HTMLSelectElement).value);
    delete $("subList").dataset.shown;
    show();
  });
  $("sectionName").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const name = $("sectionName").querySelector("input")!.value.trim();
    void working(ev.submitter, () => change(renameSection(tree, section, name), `שם מדור ${section}: ${name}`));
  });
  $("newSub").addEventListener("click", () => showNew());
  $("subList").addEventListener("submit", (ev) => {
    ev.preventDefault();
    void working(ev.submitter, () => onSubmit(ev.target as HTMLFormElement));
  });
  $("subList").addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest<HTMLButtonElement>("button[data-do]");
    if (button) void working(button, async () => onButton(button));
  });
}
