// The catalog page: search panel (bottom sheet on phones) over a full-screen 3D library.

import { loadShelfConfig, syncShelves } from "../lib/data";
import {
  FALLBACK_SHELF_CONFIG,
  findLocations,
  latestByShelf,
  shelfCount,
  toRanges,
  type ShelfConfig,
  type ShelfHit,
  type ShelfRange,
  type Submission,
} from "../lib/shelves";
import type { BookDetail, SearchMode, Section } from "../lib/types";
import { escapeHtml, padCode } from "../lib/text";
import type { LibraryScene } from "../scene/library";
import { CatalogClient } from "./catalog-client";
import { cardHtml, colName, detailHtml, locHtml, sectionsHtml, skeletonHtml } from "./render";
import { initSheet } from "./sheet";

const PAGE = 40;
const PLACEHOLDERS: Record<SearchMode, string> = {
  all: "שם ספר, מחבר או מספר מיון…",
  title: "שם הספר, למשל: האמונות והדעות",
  author: 'שם המחבר או כינויו, למשל: רש"י',
  code: "מספר מיון, למשל: 230.02",
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = $<HTMLInputElement>("q");
const statusEl = $("status");
const listView = $("listView");
const listHead = $("listHead");
const results = $("results");
const sentinel = $("sentinel");
const detailView = $("detailView");
const toastEl = $("toast");
const colTip = $("colTip");

const params = new URLSearchParams(location.search);
const state = {
  mode: (params.get("mode") as SearchMode) || "all",
  sections: [] as Section[],
  openTop: null as string | null,
  total: 0,
  shown: 0,
  ready: false,
  detail: null as BookDetail | null,
};

let shelfConfig: ShelfConfig = FALLBACK_SHELF_CONFIG;
let latest = new Map<string, Submission>();
let ranges: ShelfRange[] | null = null;
let scene: LibraryScene | null = null;
const shelvesFor = (col: string) => shelfCount(col, shelfConfig);

// ------------------------------------------------------------------ catalog

const catalog = new CatalogClient(
  (total, sections, fresh) => {
    state.sections = sections;
    const first = !state.ready;
    state.ready = true;
    statusEl.textContent = `${total.toLocaleString()} ספרים בקטלוג`;
    document.body.classList.add("is-ready");
    if (first || fresh) void runSearch(false);
    if (first && params.get("book")) void openBook(params.get("book")!, false);
  },
  (message) => {
    console.error("catalog:", message);
    if (state.ready) statusEl.textContent += " · מוצג מהזיכרון המקומי";
    else {
      statusEl.textContent = "לא ניתן לטעון את הקטלוג כרגע";
      results.innerHTML = `<p class="empty">בדקו את החיבור ונסו לרענן את הדף.</p>`;
      document.body.classList.add("is-ready");
    }
  },
);

// ------------------------------------------------------------------ search + browse

let searchSeq = 0;

async function runSearch(resetScroll = true) {
  const q = input.value.trim();
  syncUrl();
  if (!state.ready) {
    results.innerHTML = skeletonHtml();
    return;
  }
  const seq = ++searchSeq;
  if (!q) {
    state.total = state.shown = 0;
    listHead.textContent = state.openTop ? "" : "עיון לפי מדורים";
    results.innerHTML = sectionsHtml(state.sections, state.openTop);
    results.dataset.kind = "browse";
    if (resetScroll) listView.scrollTop = 0;
    return;
  }
  const { total, items } = await catalog.search(q, state.mode, 0, PAGE);
  if (seq !== searchSeq) return;
  state.total = total;
  state.shown = items.length;
  results.dataset.kind = "results";
  listHead.textContent = total ? (total === 1 ? "נמצא ספר אחד" : `נמצאו ${total.toLocaleString()} ספרים`) : "";
  results.innerHTML = items.length
    ? items.map(cardHtml).join("")
    : `<p class="empty">לא נמצאו ספרים עבור “${escapeHtml(q)}”.<br><span class="muted">נסו מילה אחרת או חיפוש לפי מחבר.</span></p>`;
  if (resetScroll) listView.scrollTop = 0;
}

async function loadMore() {
  if (!state.ready || state.shown >= state.total || !input.value.trim()) return;
  const seq = searchSeq;
  const { items } = await catalog.search(input.value.trim(), state.mode, state.shown, PAGE);
  if (seq !== searchSeq) return;
  results.insertAdjacentHTML("beforeend", items.map((b, i) => cardHtml(b, i)).join(""));
  state.shown += items.length;
}

new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void loadMore(), {
  root: listView,
  rootMargin: "600px",
}).observe(sentinel);

function setMode(mode: SearchMode) {
  state.mode = mode;
  document.querySelectorAll<HTMLButtonElement>("#modes [data-mode]").forEach((b) => {
    b.setAttribute("aria-checked", String(b.dataset.mode === mode));
  });
  input.placeholder = PLACEHOLDERS[mode];
  input.inputMode = mode === "code" ? "decimal" : "search";
}

let debounce = 0;
input.addEventListener("input", () => {
  clearTimeout(debounce);
  debounce = window.setTimeout(() => void runSearch(), 70);
  if (state.detail) closeDetail(false);
});
input.addEventListener("focus", () => sheet.expand());
$("modes").addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-mode]");
  if (!btn) return;
  setMode(btn.dataset.mode as SearchMode);
  void runSearch();
  input.focus();
});

results.addEventListener("click", (ev) => {
  const t = ev.target as HTMLElement;
  const card = t.closest<HTMLElement>(".card[data-id]");
  if (card) return void openBook(card.dataset.id!);
  const top = t.closest<HTMLElement>("[data-top]");
  if (top) {
    state.openTop = top.dataset.top || null;
    return void runSearch();
  }
  const sub = t.closest<HTMLElement>("[data-code]");
  if (sub) {
    input.value = sub.dataset.code!;
    void runSearch();
  }
});

// ------------------------------------------------------------------ book page

let bookSeq = 0;
/** A book that is still loading keeps its ?book= in the URL. */
let pendingBook: string | null = params.get("book");

async function openBook(id: string, push = true) {
  const seq = ++bookSeq;
  pendingBook = id;
  const book = await catalog.book(id);
  if (seq !== bookSeq) return;
  pendingBook = null;
  if (!book) return toast("הספר לא נמצא בקטלוג");
  state.detail = book;
  detailView.innerHTML = detailHtml(book);
  detailView.hidden = false;
  listView.hidden = true;
  detailView.querySelector<HTMLElement>(".detail-scroll")!.scrollTop = 0;
  if (push) history.pushState({ book: id }, "", urlFor(id));
  else history.replaceState({ book: id }, "", urlFor(id));
  document.title = `${book.title} · קטלוג הספרייה`;
  sheet.half();
  renderLocation(true);
}

function closeDetail(viaHistory = true) {
  if (!state.detail) return;
  state.detail = null;
  detailView.hidden = true;
  listView.hidden = false;
  document.title = "קטלוג הספרייה";
  scene?.clearFocus();
  scene?.overview();
  if (viaHistory && history.state?.book) history.back();
  else syncUrl();
}

let currentHits: ShelfHit[] = [];

/** Fills the location block; fly = also move the 3D camera there. */
function renderLocation(fly: boolean) {
  const b = state.detail;
  const body = detailView.querySelector(".loc-body");
  if (!b || !body || !ranges) return;
  const { hits, missingVols } = findLocations(ranges, b.shelfCode, b.shelfVols);
  currentHits = hits;
  body.innerHTML = locHtml(hits, missingVols, shelvesFor);
  if (fly) focusHits(hits);
}

function focusHits(hits: ShelfHit[]) {
  if (!scene || !hits.length) return scene?.clearFocus();
  const first = hits[0]!;
  const label =
    hits.length > 1 && new Set(hits.map((h) => h.col)).size > 1
      ? `${hits.length} מדפים`
      : `${colName(first.col)} · מדף ${first.shelf}`;
  scene.focus(hits, label);
}

detailView.addEventListener("click", (ev) => {
  const t = ev.target as HTMLElement;
  const action = t.closest<HTMLElement>("[data-action]")?.dataset.action;
  if (action === "back") return closeDetail();
  if (action === "share") return void share();
  const open = t.closest<HTMLElement>("[data-open]");
  if (open) return void openBook(open.dataset.open!);
  const hit = t.closest<HTMLElement>("[data-hit]");
  if (hit) {
    const h = currentHits[Number(hit.dataset.hit)];
    if (h) {
      focusHits([h]);
      sheet.half();
    }
  }
});

async function share() {
  if (!state.detail) return;
  const url = location.href;
  try {
    if (navigator.share) await navigator.share({ title: state.detail.title, url });
    else {
      await navigator.clipboard.writeText(url);
      toast("הקישור הועתק");
    }
  } catch {
    /* share sheet dismissed */
  }
}

// ------------------------------------------------------------------ url + keys

function urlFor(book?: string) {
  const p = new URLSearchParams();
  const q = input.value.trim();
  if (q) p.set("q", q);
  if (state.mode !== "all") p.set("mode", state.mode);
  if (book) p.set("book", book);
  const s = p.toString();
  return s ? `?${s}` : location.pathname;
}

function syncUrl() {
  history.replaceState(history.state, "", urlFor(state.detail?.id ?? pendingBook ?? undefined));
}

window.addEventListener("popstate", () => {
  const id = new URLSearchParams(location.search).get("book");
  if (id) void openBook(id, false);
  else closeDetail(false);
});

document.addEventListener("keydown", (ev) => {
  if (ev.key === "/" && document.activeElement !== input) {
    ev.preventDefault();
    input.focus();
    input.select();
  } else if (ev.key === "Escape") {
    if (!colTip.hidden) colTip.hidden = true;
    else if (state.detail) closeDetail();
    else if (input.value) {
      input.value = "";
      void runSearch();
    } else if (state.openTop) {
      state.openTop = null;
      void runSearch();
    }
  }
});

let toastTimer = 0;
function toast(text: string) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  toastEl.classList.remove("out");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.classList.add("out");
    setTimeout(() => (toastEl.hidden = true), 250);
  }, 2200);
}

// ------------------------------------------------------------------ 3D + shelves

const sheet = initSheet($("panel"), $("grabber"), (right, bottom) => scene?.setInsets(right, bottom));

function showColumnTip(col: { id: string } | null, at: { x: number; y: number }) {
  if (!col) return void (colTip.hidden = true);
  const rows = Array.from({ length: shelvesFor(col.id) }, (_, i) => {
    const r = latest.get(`${col.id}|${i + 1}`);
    const text = !r
      ? `<span class="muted">לא מופה</span>`
      : r.status === "indexed"
        ? `<bdi dir="ltr">${escapeHtml(padCode(r.start_code))} – ${escapeHtml(padCode(r.end_code))}</bdi>`
        : `<span class="muted">${r.status === "empty" ? "ריק" : "לא מקוטלג"}</span>`;
    return `<li><span>מדף ${i + 1}</span>${text}</li>`;
  }).join("");
  colTip.innerHTML = `<div class="col-tip-head"><strong>עמודה <bdi dir="ltr">${escapeHtml(colName(col.id))}</bdi></strong>
    <button type="button" class="icon-btn" data-close aria-label="סגירה"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button></div>
    <ul>${rows}</ul>`;
  colTip.hidden = false;
  // Above the tap point, kept inside the screen
  const { offsetWidth: w, offsetHeight: h } = colTip;
  colTip.style.left = `${Math.max(12, Math.min(at.x - w / 2, innerWidth - w - 12))}px`;
  colTip.style.top = `${Math.max(12, at.y - h - 12)}px`;
}

colTip.addEventListener("click", (ev) => {
  if ((ev.target as Element).closest("[data-close]")) colTip.hidden = true;
});

async function startScene() {
  const host = $("scene");
  const note = $("sceneNote");
  const [mod, svg, cfg] = await Promise.all([
    import("../scene/library"),
    fetch(`${import.meta.env.BASE_URL}data/library_map.svg`).then((r) => r.text()),
    loadShelfConfig().catch(() => FALLBACK_SHELF_CONFIG),
  ]);
  shelfConfig = cfg;
  if (!mod.webglAvailable()) {
    note.textContent = "הדפדפן אינו תומך בתצוגה תלת-ממדית. המיקום מופיע בפרטי הספר.";
    note.hidden = false;
    return;
  }
  const { parsePlan } = await import("../scene/plan");
  scene = new mod.LibraryScene(host, parsePlan(svg), shelvesFor);
  scene.onColumnClick = showColumnTip;
  sheet.reportInsets();
  host.classList.add("is-live");
  if (state.detail) renderLocation(true);
}

startScene().catch((err: unknown) => {
  console.error("3D view:", err);
  const note = $("sceneNote");
  note.textContent = "לא ניתן להציג את המפה התלת-ממדית כרגע.";
  note.hidden = false;
});

syncShelves((rows) => {
  const byShelf = latestByShelf(rows);
  latest = new Map([...byShelf].map(([k, v]) => [k.toLowerCase(), v]));
  ranges = toRanges(byShelf);
  renderLocation(!!state.detail && !scene?.hasFocus);
}).catch((err: unknown) => {
  console.error("shelves:", err);
  if (!ranges) {
    ranges = [];
    const body = detailView.querySelector(".loc-body");
    if (body) body.innerHTML = `<p class="muted">לא ניתן לטעון את מפת המדפים כרגע.</p>`;
  }
});

// ------------------------------------------------------------------ boot

input.value = params.get("q") || "";
setMode(state.mode);
void runSearch();
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  addEventListener("load", () => void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`));
  // A new deploy's worker takes over: reload once so the page and its files match
  if (navigator.serviceWorker.controller)
    navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
}
