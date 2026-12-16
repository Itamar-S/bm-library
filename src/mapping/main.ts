// Staff tool: click a column on the plan and record what each of its shelves holds.
// Every save appends rows to Supabase table shelf_submissions; the newest row per shelf wins.
// Saving needs the library code, once per device (see lib/access.ts).

import { floorPlan } from "../scene/plan";
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_KEY, SUPABASE_URL } from "../config";
import { askForCode, errorText, forgetAccess, hasAccess, token } from "../lib/access";
import { shelfIndex } from "../lib/catalog";
import { loadShelfConfig, syncBooks } from "../lib/data";
import { fetchAll, rpc } from "../lib/rest";
import "../lib/test-banner";
import {
  COLUMN_ID,
  FALLBACK_SHELF_CONFIG,
  latestByShelf,
  validShelfRange,
  shelfCount,
  type ShelfConfig,
  type Submission,
} from "../lib/shelves";

const TABLE = "shelf_submissions";
const db = createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const mapEl = $("map");
const drawer = $("drawer");
const shelfList = $("shelfList");
const footer = $("drawerFooter");

interface Col {
  id: string;
  letter: string;
  shelves: number;
  el: Element;
  disabled: boolean;
}

/** Columns N1-N3 (English books) are not mapped. */
const isDisabled = (id: string) => /^n[1-3](_\d+)?$/i.test(id);
const STATUS_LABELS: Record<string, string> = { empty: "ריק", unindexed: "לא מקוטלג" };

const columns = new Map<string, Col>();
let latest = new Map<string, Submission>();
let catalog: { code: string; vol: number | null }[] = [];
let shelfConfig: ShelfConfig = FALLBACK_SHELF_CONFIG;
let configLoaded = false;
let active: string | null = null;
let editing = false;
let dirty = false;
let saving = false;
let revision = "";
let reloadSeq = 0;

const columnRevision = (id: string) => JSON.stringify(columnShelves(id).map((s) => s?.created_at));

function canLeave() {
  return !saving && (!dirty || confirm("לצאת בלי לשמור את השינויים?"));
}

window.addEventListener("beforeunload", (event) => {
  if (dirty || saving) {
    event.preventDefault();
    event.returnValue = true;
  }
});
shelfList.addEventListener("input", () => (dirty = true));

/** Typing "50342" gives "503.42". */
const formatDewey = (v: string) =>
  !v.includes(".") && /^\d{4,}/.test(v.trim()) ? `${v.trim().slice(0, 3)}.${v.trim().slice(3)}` : v.trim();
const digits = (v: string) => (v.match(/\d/g) || []).length;

/** Is (code, vol) in the catalog, and what comes right after it on the shelves? */
function lookup(code: string, vol: number) {
  if (!catalog.length || !code) return { exists: false, next: null };
  let lo = 0,
    hi = catalog.length - 1,
    idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const it = catalog[mid]!;
    const cmp = it.code !== code ? (it.code < code ? -1 : 1) : (it.vol || 0) - vol;
    if (cmp === 0) {
      idx = mid;
      break;
    }
    if (cmp < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  if (idx === -1 && vol === 0) {
    let last = -1;
    for (let i = lo; i < catalog.length && catalog[i]!.code === code; i++) last = i;
    if (last !== -1) return { exists: true, next: catalog[last + 1] ?? null };
  }
  return idx !== -1 ? { exists: true, next: catalog[idx + 1] ?? null } : { exists: false, next: null };
}

function columnShelves(id: string) {
  const col = columns.get(id)!;
  return Array.from({ length: col.shelves }, (_, i) => latest.get(`${id}|${i + 1}`) ?? null);
}
const isComplete = (id: string) => columnShelves(id).every(Boolean);

/** First shelf of a column usually continues where the previous column ended. */
function prefillFromPrevious(id: string) {
  const ordered = [...columns.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const prev = ordered[ordered.indexOf(id) - 1];
  if (!prev || !isComplete(prev)) return null;
  const last = columnShelves(prev)
    .reverse()
    .find((s) => s?.status === "indexed");
  if (!last?.end_code) return null;
  const cat = lookup(last.end_code, last.end_vol || 0);
  if (cat.exists && cat.next) return { code: cat.next.code, vol: cat.next.vol ?? "" };
  if (last.end_vol) return { code: last.end_code, vol: last.end_vol + 1 };
  return { code: last.end_code, vol: "" };
}

function shelfSourceText(col: Col) {
  const n = col.shelves;
  if (!configLoaded) return `${n} מדפים · ברירת מחדל (shelf_config.json לא נטען)`;
  const id = col.id.toLowerCase(),
    base = id.replace(/_\d+$/, "");
  const cols = shelfConfig.columns || {};
  if (cols[id] != null || cols[base] != null) return `${n} מדפים · מוגדר לעמודה ב-shelf_config.json`;
  if ((shelfConfig.letters || {})[col.letter.toLowerCase()] != null)
    return `${n} מדפים · לפי האות ${col.letter.toUpperCase()}`;
  return `${n} מדפים · ברירת המחדל`;
}

// ------------------------------------------------------------------ map

const zoom = $("zoomMap");
zoom.addEventListener("click", () => {
  const enlarged = mapEl.classList.toggle("enlarged");
  zoom.setAttribute("aria-pressed", String(enlarged));
  mapEl.scrollTo({ left: (mapEl.clientWidth - mapEl.scrollWidth) / 2, top: 0 });
});

function refreshMap() {
  let done = 0,
    total = 0;
  for (const col of columns.values()) {
    if (col.disabled) continue;
    total++;
    const complete = isComplete(col.id);
    col.el.classList.toggle("col-complete", complete);
    if (complete) done++;
  }
  $("stats").textContent = `${done}/${total} עמודות ממופות`;
  $("meter").style.width = `${total ? (done / total) * 100 : 0}%`;
}

async function reload() {
  const seq = ++reloadSeq;
  const rows = await fetchAll<Submission>(TABLE, "*", "created_at.asc,id.asc");
  if (seq !== reloadSeq) return;
  latest = latestByShelf(rows);
  refreshMap();
  if (active && !dirty && !saving) renderDrawer();
}

// ------------------------------------------------------------------ drawer

function openDrawer(id: string) {
  if (mapEl.inert || active === id || !canLeave()) return;
  if (active) columns.get(active)?.el.classList.remove("col-selected");
  active = id;
  editing = false;
  const col = columns.get(id)!;
  col.el.classList.add("col-selected");
  $("drawerTitle").textContent = `עמודה ${id.toUpperCase()}`;
  $("shelfSource").textContent = shelfSourceText(col);
  renderDrawer();
  drawer.hidden = false;
}

function closeDrawer() {
  if (!canLeave()) return;
  dirty = false;
  drawer.hidden = true;
  const el = active && columns.get(active)?.el;
  if (el) {
    el.classList.remove("col-selected");
    (el as SVGElement).focus(); // back where the keyboard left the map
  }
  active = null;
  editing = false;
}

function card(num: number): HTMLElement | null {
  return shelfList.querySelector<HTMLElement>(`.shelf[data-num="${num}"]`);
}
const field = (c: HTMLElement, cls: string) => c.querySelector<HTMLInputElement>(`.${cls}`)!;

function renderDrawer() {
  const col = columns.get(active!)!;
  dirty = false;
  revision = columnRevision(col.id);
  const shelves = columnShelves(col.id);
  const complete = shelves.every(Boolean);
  const locked = complete && !editing;
  const prefill = complete ? null : prefillFromPrevious(col.id);
  shelfList.innerHTML = "";
  footer.innerHTML = "";

  shelves.forEach((sub, i) => {
    const num = i + 1;
    const el = document.createElement("div");
    el.className = `shelf${complete ? " is-saved" : ""}`;
    el.dataset.num = String(num);
    el.dataset.mode = sub ? sub.status : "indexed";
    el.style.setProperty("--i", String(i));
    el.innerHTML = `
      <div class="shelf-top"><span>${num === 1 ? "מדף 1 (עליון)" : `מדף ${num}`}</span><span class="tag">${locked ? "נשמר ✓" : "חובה"}</span></div>
      <div class="inputs">
        <input class="code-in start" inputmode="decimal" placeholder="התחלה 503.42" dir="ltr" aria-label="מספר קטלוגי בתחילת המדף" />
        <input class="vol-in start-vol" type="number" inputmode="numeric" min="1" placeholder="כרך" aria-label="כרך" />
        <span class="dash">-</span>
        <input class="code-in end" inputmode="decimal" placeholder="סוף 503.89" dir="ltr" aria-label="מספר קטלוגי בסוף המדף" />
        <input class="vol-in end-vol" type="number" inputmode="numeric" min="1" placeholder="כרך" aria-label="כרך" />
      </div>
      <div class="feedback"></div>
      <div class="segmented" role="radiogroup">
        <button type="button" data-m="indexed">טווח</button>
        <button type="button" data-m="empty">ריק</button>
        <button type="button" data-m="unindexed">לא מקוטלג</button>
      </div>`;
    const sIn = field(el, "start"),
      sVol = field(el, "start-vol"),
      eIn = field(el, "end"),
      eVol = field(el, "end-vol");
    const inputs = [sIn, sVol, eIn, eVol];
    const fb = el.querySelector<HTMLElement>(".feedback")!;
    const modes = [...el.querySelectorAll<HTMLButtonElement>("[data-m]")];
    const setActive = (m: string) => modes.forEach((b) => b.classList.toggle("on", b.dataset.m === m));
    setActive(el.dataset.mode!);

    if (sub?.status === "indexed") {
      sIn.value = sub.start_code ?? "";
      sVol.value = sub.start_vol ? String(sub.start_vol) : "";
      eIn.value = sub.end_code ?? "";
      eVol.value = sub.end_vol ? String(sub.end_vol) : "";
    } else if (sub) {
      inputs.forEach((x) => (x.disabled = true));
      sIn.placeholder = STATUS_LABELS[sub.status] ?? sub.status;
    } else if (i === 0 && prefill) {
      sIn.value = prefill.code;
      sVol.value = String(prefill.vol);
    }

    if (locked) {
      [...inputs, ...modes].forEach((x) => (x.disabled = true));
    } else {
      modes.forEach((b) =>
        b.addEventListener("click", () => {
          if (el.dataset.mode === b.dataset.m) return;
          dirty = true;
          el.dataset.mode = b.dataset.m!;
          setActive(b.dataset.m!);
          const off = b.dataset.m !== "indexed";
          inputs.forEach((x) => {
            x.disabled = off;
            if (off) x.value = "";
          });
          fb.textContent = "";
          if (off) advance(num);
          else sIn.focus();
        }),
      );
      let endTouched = !!sub;
      sIn.addEventListener("input", () => {
        sIn.value = formatDewey(sIn.value);
        if (!endTouched && !eIn.value && sIn.value.includes(".")) eIn.value = `${sIn.value.split(".")[0]}.`;
        if (digits(sIn.value) >= 5) {
          eIn.focus();
          eIn.setSelectionRange(eIn.value.length, eIn.value.length);
        }
      });
      eIn.addEventListener("input", () => {
        endTouched = true;
        eIn.value = formatDewey(eIn.value);
        const cat = lookup(eIn.value, parseInt(eVol.value, 10) || 0);
        fb.className = `feedback${cat.exists ? " ok" : ""}`;
        fb.textContent =
          eIn.value.length < 6
            ? ""
            : !cat.exists
              ? "? לא נמצא בקטלוג"
              : cat.next
                ? `✓ הבא בתור: ⁦${cat.next.code}⁩${cat.next.vol ? ` כרך ${cat.next.vol}` : ""}`
                : "✓ סוף הקטלוג";
        if (digits(eIn.value) >= 5) advance(num);
      });
      eVol.addEventListener("input", () => syncNext(num));
      for (const x of [sIn, sVol])
        x.addEventListener("keydown", (e) => e.key === "Enter" && (e.preventDefault(), eIn.focus()));
      for (const x of [eIn, eVol])
        x.addEventListener("keydown", (e) => e.key === "Enter" && (e.preventDefault(), advance(num)));
    }
    shelfList.appendChild(el);
  });

  const btn = document.createElement("button");
  btn.type = "button";
  if (locked) {
    btn.className = "btn";
    btn.textContent = "עריכה ותיקון העמודה";
    btn.onclick = () => {
      editing = true;
      renderDrawer();
    };
  } else {
    btn.className = "btn primary";
    btn.textContent = `שמירת ${col.shelves} המדפים`;
    btn.onclick = () => void save(btn);
    const firstEmpty =
      [...shelfList.querySelectorAll<HTMLInputElement>(".start:not(:disabled)")].find((x) => !x.value) ??
      shelfList.querySelector<HTMLInputElement>(".end:not(:disabled)");
    requestAnimationFrame(() => firstEmpty?.focus());
  }
  footer.appendChild(btn);
}

/** Predict the next shelf's start from this shelf's end. */
function syncNext(num: number): boolean {
  const next = card(num + 1);
  const prev = card(num);
  if (!next || !prev || next.dataset.mode !== "indexed") return false;
  const eCode = field(prev, "end").value.trim();
  const eVol = parseInt(field(prev, "end-vol").value, 10) || 0;
  const nStart = field(next, "start"),
    nVol = field(next, "start-vol"),
    nEnd = field(next, "end");
  if ((nStart.value || nVol.value) && next.dataset.suggestion !== JSON.stringify([nStart.value, nVol.value]))
    return false;
  const cat = lookup(eCode, eVol);
  let code: string | null = null,
    vol = "";
  if (cat.exists && cat.next) {
    code = cat.next.code;
    vol = cat.next.vol ? String(cat.next.vol) : "";
  } else if (eCode && eVol > 0) {
    code = eCode;
    vol = String(eVol + 1);
  }
  if (!code) return false;
  next.dataset.suggestion = JSON.stringify([code, vol]);
  nStart.value = code;
  nVol.value = vol;
  if (!nEnd.value && code.includes(".")) nEnd.value = `${code.split(".")[0]}.`;
  return true;
}

function advance(num: number) {
  const next = card(num + 1);
  if (next && next.dataset.mode === "indexed") {
    const target = syncNext(num) ? field(next, "end") : field(next, "start");
    target.focus();
    target.setSelectionRange(target.value.length, target.value.length);
  } else footer.querySelector("button")?.focus();
}

async function save(btn: HTMLButtonElement) {
  if (!active || saving) return;
  const id = active;
  const rows = [];
  for (const c of shelfList.querySelectorAll<HTMLElement>(".shelf")) {
    c.classList.remove("is-error");
    const num = Number(c.dataset.num);
    const status = c.dataset.mode!;
    if (status === "indexed") {
      const start = field(c, "start").value.trim();
      const end = field(c, "end").value.trim();
      if (!start || !end) {
        c.classList.add("is-error");
        field(c, start ? "end" : "start").focus();
        return toast(`חסר טווח במדף ${num}`);
      }
      const startVol = field(c, "start-vol");
      const endVol = field(c, "end-vol");
      for (const volume of [startVol, endVol]) {
        if (!volume.validity.valid || (volume.value && !Number.isSafeInteger(volume.valueAsNumber))) {
          c.classList.add("is-error");
          volume.focus();
          return toast(`יש להזין מספר כרך שלם וחיובי במדף ${num}`);
        }
      }
      if (!validShelfRange(start, end, Number(startVol.value), Number(endVol.value))) {
        c.classList.add("is-error");
        field(c, "end").focus();
        return toast(`טווח לא תקין במדף ${num}. בדקו את המספרים ואת סדר הכרכים`);
      }
      rows.push({
        column_id: id,
        shelf_num: num,
        status,
        start_code: start,
        start_vol: startVol.valueAsNumber || null,
        end_code: end,
        end_vol: endVol.valueAsNumber || null,
      });
    } else {
      rows.push({
        column_id: id,
        shelf_num: num,
        status,
        start_code: null,
        start_vol: null,
        end_code: null,
        end_vol: null,
      });
    }
  }
  saving = true;
  shelfList.inert = true;
  btn.disabled = true;
  btn.classList.add("is-busy");
  try {
    await reload();
    if (columnRevision(id) !== revision) return toast("העמודה השתנתה מאז הפתיחה. סגרו ופתחו אותה מחדש לפני השמירה.");
    const res = await rpc<{ error?: string; rows?: Submission[] }>("save_shelves", {
      p_token: token(),
      p_column: id,
      p_rows: rows,
    });
    if (res.error === "unauthorized") {
      // The code was changed meanwhile: enter the new one, the typed shelves stay
      forgetAccess();
      await askForCode();
      return toast("הקוד אומת. לחצו שוב על שמירה.");
    }
    if (!res.rows) return toast(errorText(res.error));
    for (const [key, row] of latestByShelf(res.rows)) latest.set(key, row);
    editing = false;
    refreshMap();
    renderDrawer();
    toast(`עמודה ${id.toUpperCase()} נשמרה`);
  } catch {
    toast("לא ניתן לשמור כרגע. בדקו את החיבור ונסו שוב.");
  } finally {
    saving = false;
    shelfList.inert = false;
    btn.disabled = false;
    btn.classList.remove("is-busy");
  }
}

let toastTimer = 0;
function toast(text: string) {
  const el = $("toast");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 2600);
}

// ------------------------------------------------------------------ boot

$("closeBtn").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => e.key === "Escape" && !drawer.hidden && closeDrawer());

async function init() {
  if (!(await hasAccess())) await askForCode();
  const cfg = await loadShelfConfig().catch(() => null);
  configLoaded = !!cfg;
  if (cfg) shelfConfig = cfg;
  else {
    const w = $("configWarning");
    w.textContent = "⚠ shelf_config.json לא נטען, לכן נקבעו 3 מדפים לעמודות D-G ו-5 לשאר.";
    w.hidden = false;
  }
  mapEl.inert = true;
  mapEl.innerHTML = floorPlan((id) => shelfCount(id, shelfConfig));
  for (const el of mapEl.querySelectorAll("svg [id]")) {
    const id = el.id.trim();
    if (!COLUMN_ID.test(id)) continue;
    const disabled = isDisabled(id);
    columns.set(id, { id, letter: id[0]!, shelves: shelfCount(id, shelfConfig), el, disabled });
    el.classList.add(disabled ? "col-disabled" : "col-node");
    if (disabled) continue;
    el.addEventListener("click", (e) => (e.stopPropagation(), openDrawer(id)));
    // A drawing has no buttons of its own: make each column one, for the keyboard and screen readers
    el.setAttribute("tabindex", "0");
    el.setAttribute("role", "button");
    el.setAttribute("aria-label", `עמודה ${id.toUpperCase()}`);
    el.addEventListener("keydown", (e) => {
      const { key } = e as KeyboardEvent;
      if (key !== "Enter" && key !== " ") return;
      e.preventDefault();
      openDrawer(id);
    });
  }

  // Catalog for "next on the shelf" suggestions; cached, so usually instant.
  void syncBooks((rows) => (catalog = shelfIndex(rows))).catch((e: unknown) => console.warn("catalog:", e));
  await reload();
  mapEl.inert = false;
  db.channel("live")
    .on("postgres_changes", { event: "*", schema: "public", table: TABLE }, () => {
      if (!saving) void reload().catch(() => toast("עדכון המפה נכשל"));
    })
    .subscribe();
}

init().catch((e: unknown) => {
  console.error(e);
  $("stats").textContent = "שגיאה בטעינה";
});
