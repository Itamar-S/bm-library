// How many shelves each column has: one number for all, one per letter, and columns that differ.
// The map and the mapping form read it from the database; until it is saved there, from shelf_config.json.

import { working } from "../lib/ask";
import { loadShelfConfig } from "../lib/data";
import { FALLBACK_SHELF_CONFIG, type ShelfConfig } from "../lib/shelves";
import { escapeHtml as e } from "../lib/text";
import type { Desk } from "./catalog";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = () => $<HTMLFormElement>("shelfForm");
const field = (name: string) => form().elements.namedItem(name) as HTMLInputElement;
const upper = (id: string) => `<bdi dir="ltr">${e(id.toUpperCase())}</bdi>`;

let desk: Desk;
let ids: string[] = [];
let columns: Record<string, number> = {};

/** Column ids in the order of the map: a1, a2 … b1 … */
async function columnIds(): Promise<string[]> {
  const { layout } = await import("../scene/model/room");
  const natural = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
  return layout(() => 1)
    .map((c) => c.id)
    .sort(natural);
}

const letters = () => [...new Set(ids.map((id) => id[0]!))];

/** A whole number from 1 to 20, null when empty, NaN when wrong. */
function number(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  const x = Number(t);
  return Number.isInteger(x) && x >= 1 && x <= 20 ? x : NaN;
}

function summary(cfg: ShelfConfig) {
  const extra = Object.keys(cfg.columns ?? {}).length;
  $("shelvesNow").textContent = `${cfg.default} מדפים${extra ? `, ${extra} חריגות` : ""}`;
}

function draw(cfg: ShelfConfig) {
  columns = { ...cfg.columns };
  field("default").value = String(cfg.default);
  $("shelfLetters").innerHTML = letters()
    .map(
      (l) =>
        `<label>${upper(l)}<input data-letter="${l}" inputmode="numeric" dir="ltr" maxlength="2" value="${cfg.letters?.[l] ?? ""}" /></label>`,
    )
    .join("");
  $<HTMLSelectElement>("shelfForm").querySelector("select")!.innerHTML = ids
    .map((id) => `<option value="${id}">${id.toUpperCase()}</option>`)
    .join("");
  drawColumns();
  summary(cfg);
  $("shelfError").textContent = "";
}

function drawColumns() {
  const list = Object.entries(columns).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
  $("shelfColumns").innerHTML =
    list
      .map(
        ([id, count]) =>
          `<li><span>עמודה ${upper(id)}: ${count} מדפים</span><button type="button" class="btn small" data-drop="${id}">הסרה</button></li>`,
      )
      .join("") || `<li class="muted">אין עמודות חריגות.</li>`;
}

async function load() {
  if (!ids.length) ids = await columnIds();
  draw(await loadShelfConfig().catch(() => FALLBACK_SHELF_CONFIG));
}

function read(): ShelfConfig | string {
  const all = number(field("default").value);
  if (all === null || Number.isNaN(all)) return "ברירת המחדל צריכה להיות מספר בין 1 ל-20.";
  const byLetter: Record<string, number> = {};
  for (const input of $("shelfLetters").querySelectorAll<HTMLInputElement>("input")) {
    const x = number(input.value);
    if (Number.isNaN(x)) return `באות ${input.dataset.letter!.toUpperCase()} צריך מספר בין 1 ל-20, או להשאיר ריק.`;
    if (x !== null) byLetter[input.dataset.letter!] = x;
  }
  return { default: all, letters: byLetter, columns };
}

async function save() {
  const cfg = read();
  if (typeof cfg === "string") return void ($("shelfError").textContent = cfg);
  if (!(await desk.call("set_shelf_config", { p_config: cfg }))) return;
  desk.toast("מספר המדפים נשמר. המפה תתעדכן בכניסה הבאה לאתר.");
  draw(cfg);
  void desk.refresh();
}

export function initShelves(host: Desk) {
  desk = host;
  const fold = $<HTMLDetailsElement>("shelfFold");
  fold.addEventListener("toggle", () => fold.open && void load());
  addEventListener("shelves", () => fold.open && void load()); // after undo in the log
  form().addEventListener("submit", (ev) => {
    ev.preventDefault();
    void working(ev.submitter, save);
  });
  form().addEventListener("input", () => ($("shelfError").textContent = ""));
  $("addShelfColumn").addEventListener("click", () => {
    const x = number(field("count").value);
    if (x === null || Number.isNaN(x)) return void ($("shelfError").textContent = "צריך מספר מדפים בין 1 ל-20.");
    columns[form().querySelector("select")!.value] = x;
    field("count").value = "";
    drawColumns();
  });
  $("shelfColumns").addEventListener("click", (ev) => {
    const id = (ev.target as HTMLElement).closest<HTMLElement>("[data-drop]")?.dataset.drop;
    if (!id) return;
    delete columns[id];
    drawColumns();
  });
}
