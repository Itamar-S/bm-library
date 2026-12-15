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
import { compressNumbers, escapeHtml, padCode } from "../lib/text";
import type { Column } from "../scene/model/room";
import type { LibraryScene } from "../scene/library";
import { nextView, type NavMode } from "../scene/nav-math";
import { CatalogClient } from "./catalog-client";
import { cardHtml, colName, detailHtml, locHtml, placeHtml, placeText, sectionsHtml, skeletonHtml } from "./render";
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
const nav = $("nav");
const navHint = $("navHint");
const navView = $("navView");
const navViews = $("navViews");
const navTool = $("navTool");
const navWhere = $("navWhere");
const guide = $("guide");

const params = new URLSearchParams(location.search);
function readMode(url: URLSearchParams): SearchMode {
  const mode = url.get("mode");
  return mode === "title" || mode === "author" || mode === "code" ? mode : "all";
}

const state = {
  mode: readMode(params),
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
let shelfLoadFailed = false;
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
    if (first && pendingBook) void openBook(pendingBook, false);
    else if (fresh && state.detail && !pendingBook) void openBook(state.detail.id, false);
  },
  (message, fatal) => {
    console.error("catalog:", message);
    if (fatal) {
      state.ready = false;
      searchSeq++;
      bookSeq++;
    }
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
    if (document.body.classList.contains("is-ready")) return;
    results.innerHTML = skeletonHtml();
    return;
  }
  const seq = ++searchSeq;
  state.total = state.shown = 0;
  if (!q) {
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
  const offset = state.shown;
  const { items } = await catalog.search(input.value.trim(), state.mode, offset, PAGE);
  if (seq !== searchSeq || offset !== state.shown) return;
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
  searchSeq++;
  state.total = 0;
  if (pendingBook) closeDetail(false);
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
    setMode("code");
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
  const refreshing = !push && state.detail?.id === id;
  if (!book) {
    if (refreshing) closeDetail(false);
    return toast("הספר לא נמצא בקטלוג");
  }
  if (refreshing && JSON.stringify(book) === JSON.stringify(state.detail)) return;
  const scroll = refreshing ? detailView.querySelector(".detail-scroll")!.scrollTop : 0;
  state.detail = book;
  // The keyboard's place is on the card or link that opened the book: both are about to go
  const keyboard = !!document.querySelector("#listView :focus-visible, #detailView :focus-visible");
  detailView.innerHTML = detailHtml(book);
  detailView.hidden = false;
  listView.hidden = true;
  if (keyboard) detailView.querySelector<HTMLElement>("[data-action=back]")!.focus();
  detailView.querySelector<HTMLElement>(".detail-scroll")!.scrollTop = scroll;
  // inApp: the entry before this one is ours, so closing the book may go back to it
  if (push) history.pushState({ book: id, inApp: true }, "", urlFor(id));
  else history.replaceState({ ...history.state, book: id }, "", urlFor(id));
  document.title = `${book.title} · קטלוג הספרייה`;
  if (!refreshing) sheet.half();
  renderLocation(true);
}

function closeDetail(viaHistory = true) {
  bookSeq++;
  pendingBook = null;
  if (!state.detail) return;
  const card = detailView.querySelector(":focus-visible") && `.card[data-id="${CSS.escape(state.detail.id)}"]`;
  state.detail = null;
  detailView.hidden = true;
  listView.hidden = false;
  if (card) results.querySelector<HTMLElement>(card)?.focus(); // back to the keyboard's place in the list
  document.title = "קטלוג הספרייה";
  scene?.clearFocus();
  if (scene?.mode === "explore") scene.show("overview");
  // A book opened from a link has no page of ours behind it: going back would leave the catalog
  if (viaHistory && history.state?.inApp) history.back();
  else syncUrl();
}

let currentHits: ShelfHit[] = [];

/** Fills the location block; fly = also move the 3D camera there. */
function renderLocation(fly: boolean) {
  const b = state.detail;
  const body = detailView.querySelector(".loc-body");
  if (!b || !body) return;
  if (shelfLoadFailed) {
    body.innerHTML = `<p class="muted">לא ניתן לטעון את מפת המדפים כרגע.</p>`;
    return;
  }
  if (!ranges) return;
  const { hits, missingVols } = findLocations(ranges, b.shelfCode, b.shelfVols);
  currentHits = hits;
  body.innerHTML = locHtml(hits, missingVols, shelvesFor, b.shelfCode);
  if (fly) focusHits(hits);
}

function focusHits(hits: ShelfHit[]) {
  closeColumnTip();
  if (!scene || !hits.length) return scene?.clearFocus();
  const first = hits[0]!;
  const label =
    new Set(hits.map((h) => h.col)).size > 1
      ? `${hits.length} מדפים`
      : hits.length > 1
        ? `${placeText(first.col, " · ")} · מדפים ${compressNumbers(hits.map((h) => h.shelf))}`
        : `${placeText(first.col, " · ")} · מדף ${first.shelf}`;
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
      sheet.half();
      focusHits([h]);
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
  } catch (err) {
    // A dismissed share sheet is no failure; a refused clipboard is
    if ((err as Error).name !== "AbortError") toast("לא ניתן להעתיק את הקישור");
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
  const book = state.detail?.id ?? pendingBook;
  history.replaceState(book ? history.state : null, "", urlFor(book ?? undefined));
}

window.addEventListener("popstate", () => {
  const url = new URLSearchParams(location.search);
  const id = url.get("book");
  const q = url.get("q") || "";
  const mode = readMode(url);
  // The entry gone back to may hold an older search than the one in the box
  const searched = q !== input.value.trim() || mode !== state.mode;
  if (searched) {
    input.value = q;
    setMode(mode);
  }
  if (id) void openBook(id, false);
  else closeDetail(false);
  if (searched) void runSearch();
});

document.addEventListener("keydown", (ev) => {
  if (ev.key === "/" && document.activeElement !== input) {
    ev.preventDefault();
    input.focus();
    input.select();
  } else if (ev.key === "Escape") {
    if (!guide.hidden) closeGuide();
    else if (navViews.hasAttribute("data-open")) closeViewMenu();
    else if (!colTip.hidden) closeColumnTip();
    else if (state.detail) closeDetail();
    else if (input.value) {
      input.value = "";
      void runSearch();
    } else if (state.openTop) {
      state.openTop = null;
      void runSearch();
    } else if (scene && scene.mode !== "overview") showView("overview");
  } else if (!ev.defaultPrevented && !ev.ctrlKey && !ev.metaKey && !ev.altKey && mapHasKeys()) {
    if (ev.code === "KeyO") {
      if (!ev.repeat && scene) showView(nextView(scene.mode));
    } else if (scene?.key(ev.code, true)) ev.preventDefault();
  }
});
document.addEventListener("keyup", (ev) => scene?.key(ev.code, false));
addEventListener("blur", () => scene?.releaseKeys());

let toastTimer = 0;
function toast(text: string) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  toastEl.classList.remove("out");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.classList.add("out");
    toastTimer = window.setTimeout(() => (toastEl.hidden = true), 250);
  }, 2200);
}

// ------------------------------------------------------------------ map controls

type Input = "touch" | "trackpad" | "mouse";
let device: Input = matchMedia("(pointer: fine)").matches ? "trackpad" : "touch";

function updateHints(mode: NavMode) {
  const mouse = device === "mouse";
  const pan = mouse ? "גררו בלחצן ימני להזזה" : "החליקו בשתי אצבעות להזזה";
  const zoom = mouse ? "גלגלו לזום" : "צבטו לזום";
  navHint.textContent =
    mode !== "explore" ? pan + ", " + zoom + ", לחצו על עמודה להצגת המדפים" : "גררו לסיבוב, " + pan + ", " + zoom;
}

$("scene").addEventListener("mapinput", (ev) => {
  const next = (ev as CustomEvent).detail === "wheel" ? "mouse" : "trackpad";
  if (device === next) return;
  device = next;
  updateHints(scene!.mode);
});

/** Map keys work while nothing else has the keyboard: the page itself, the map's own buttons, a book's bar. */
const mapHasKeys = () => {
  const a = document.activeElement;
  return !a || a === document.body || a === $("scene") || nav.contains(a) || !!a.closest(".detail-bar");
};

const VIEW_NAMES: Record<NavMode, string> = { overview: "תלת-ממד", explore: "סיור", plan: "מבט על" };

function showView(mode: NavMode) {
  closeColumnTip();
  scene?.show(mode);
}

function setTool(tool: "pan" | "orbit") {
  nav.dataset.tool = tool;
  navTool.title = tool === "pan" ? "מעבר לכפתורי סיבוב" : "מעבר לכפתורי הזזה";
  navTool.setAttribute("aria-label", navTool.title);
}

let hintTimer = 0;
function showMode(mode: NavMode) {
  if (mode !== "explore") closeColumnTip();
  nav.dataset.mode = mode;
  const name = VIEW_NAMES[mode];
  const next = `מעבר לתצוגת ${VIEW_NAMES[nextView(mode)]}`;
  $("navViewText").textContent = name;
  $("navStatus").textContent = `תצוגה נוכחית: ${name}`;
  navView.title = `${next} (O)`;
  navView.setAttribute("aria-label", `תצוגה: ${name}. ${next}`);
  for (const b of navViews.querySelectorAll<HTMLElement>("[data-view]"))
    b.setAttribute("aria-pressed", String(b.dataset.view === mode));
  setTool(mode === "explore" ? "orbit" : "pan");
  updateHints(mode);
  navHint.classList.add("is-on");
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => navHint.classList.remove("is-on"), 4500);
}

// A long press on the view button opens all the views. A mouse or the keyboard opens them by resting on it (app.css).
let menuTimer = 0;
let menuOpened = false;
const closeViewMenu = () => navViews.removeAttribute("data-open");
navView.addEventListener("pointerdown", (ev) => {
  menuOpened = false;
  clearTimeout(menuTimer);
  if (ev.pointerType === "mouse") return;
  menuTimer = window.setTimeout(() => {
    menuOpened = true;
    navViews.setAttribute("data-open", "");
  }, 420);
});
for (const end of ["pointerup", "pointerleave", "pointercancel"])
  navView.addEventListener(end, () => clearTimeout(menuTimer));
navView.addEventListener("contextmenu", (ev) => ev.preventDefault());
document.addEventListener("pointerdown", (ev) => {
  if (!navViews.contains(ev.target as Node)) closeViewMenu();
});

/** "Where am I": the row and column the view rests by. */
function showWhere(col: { id: string } | null) {
  navWhere.hidden = !col;
  if (col) navWhere.innerHTML = `אתם ליד ${placeHtml(col.id)}`;
}

// A quick click steps once. Holding uses the same continuous motion as the keyboard.
let holdTimer = 0;
let repeating = false;
let heldKey = "";
function releaseButton() {
  clearTimeout(holdTimer);
  if (heldKey) scene?.key(heldKey, false);
  heldKey = "";
}

nav.addEventListener("pointerdown", (ev) => {
  const button = (ev.target as Element).closest<HTMLButtonElement>("[data-key]");
  const key = button?.dataset.key;
  if (!button || !key || ev.button !== 0 || !ev.isPrimary) return;
  button.setPointerCapture(ev.pointerId);
  releaseButton();
  repeating = false;
  holdTimer = window.setTimeout(() => {
    repeating = true;
    heldKey = key;
    scene?.key(key, true);
  }, 180);
});
nav.addEventListener("lostpointercapture", (ev) => {
  if (ev.isPrimary) releaseButton();
});
addEventListener("blur", releaseButton);

nav.addEventListener("click", (ev) => {
  const button = (ev.target as Element).closest<HTMLButtonElement>("button");
  if (!button) return;
  const { nav: action, key, view } = button.dataset;
  if (view) {
    closeViewMenu();
    showView(view as NavMode);
  } else if (action === "next") {
    if (menuOpened && ev.detail) return; // the click that ends a long press
    closeViewMenu();
    if (scene) showView(nextView(scene.mode));
  } else if (action === "reset") showView(scene?.mode === "plan" ? "plan" : "overview");
  else if (action === "tool") setTool(nav.dataset.tool === "pan" ? "orbit" : "pan");
  else if (key && (!ev.detail || !repeating)) {
    if (key === "Equal" || key === "Minus") scene?.zoom(key === "Equal" ? 0.6 : 1 / 0.6);
    else {
      releaseButton();
      heldKey = key;
      scene?.key(key, true);
      holdTimer = window.setTimeout(releaseButton, 140);
    }
  }
});

// ------------------------------------------------------------------ first-visit guide

const GUIDE_SEEN = "bm.guide.seen";

/** Storage can be blocked (private mode, embedded views): then the guide simply shows again. */
function guideSeen(set?: true): boolean {
  try {
    if (set) localStorage.setItem(GUIDE_SEEN, "1");
    return localStorage.getItem(GUIDE_SEEN) === "1";
  } catch {
    return false;
  }
}

function showGuide() {
  if (guideSeen() || state.detail) return;
  guide.hidden = false;
  // A dialog takes the keyboard, unless a search is already being typed
  if (document.activeElement === document.body) $("guideOk").focus({ preventScroll: true });
}

function closeGuide() {
  if (guide.hidden || guide.classList.contains("out")) return;
  guideSeen(true);
  guide.classList.add("out");
  setTimeout(() => (guide.hidden = true), 250);
}

$("guideOk").addEventListener("click", closeGuide);
// Reaching for the map is as good as "got it"
$("scene").addEventListener("pointerdown", closeGuide);
nav.addEventListener("pointerdown", closeGuide);
$("panel").addEventListener("focusin", closeGuide);

// ------------------------------------------------------------------ 3D + shelves

const sheet = initSheet($("panel"), $("grabber"), (right, bottom) => {
  closeColumnTip();
  scene?.setInsets(right, bottom);
  // the guide centres itself in the canvas left free
  document.documentElement.style.setProperty("--free-r", `${right}px`);
  document.documentElement.style.setProperty("--free-b", `${bottom}px`);
});

function closeColumnTip() {
  if (colTip.hidden) return;
  const keyboard = colTip.querySelector(":focus-visible");
  colTip.hidden = true;
  scene?.selectColumn(null);
  if (keyboard) $("scene").focus({ preventScroll: true });
}

function showColumnTip(col: Column | null, zoom = false) {
  if (!col) return closeColumnTip();
  scene?.selectColumn(col);
  const rows = Array.from({ length: col.shelves }, (_, i) => {
    const r = latest.get(`${col.id}|${i + 1}`);
    const text = !r
      ? `<span class="muted">לא מופה</span>`
      : r.status === "indexed"
        ? `<bdi dir="ltr">${escapeHtml(padCode(r.start_code))} - ${escapeHtml(padCode(r.end_code))}</bdi>`
        : `<span class="muted">${r.status === "empty" ? "ריק" : "לא מקוטלג"}</span>`;
    return `<li><button type="button" data-shelf="${i + 1}" aria-pressed="false"><span>מדף ${i + 1}</span>${text}</button></li>`;
  }).join("");
  colTip.innerHTML = `<div class="col-tip-head"><strong id="column-title">עמודה <bdi dir="ltr">${escapeHtml(colName(col.id))}</bdi></strong>
    <button type="button" data-zoom>התקרבו לעמודה</button>
    <button type="button" class="icon-btn" data-close aria-label="סגירה"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button></div>
    <ul>${rows}</ul>`;
  colTip.hidden = false;
  // Overlay the map without changing its projection or the camera's fitted view.
  const dock = (centered: boolean) => {
    colTip.removeAttribute("style");
    if (!scene || innerWidth <= 760) return;
    const bounds = nav.getBoundingClientRect();
    const anchor = scene.columnPosition(col);
    const top = bounds.top + 50,
      bottom = navViews.getBoundingClientRect().top - 12;
    colTip.style.maxHeight = `${Math.max(100, bottom - top)}px`;
    const width = colTip.offsetWidth;
    const x =
      centered || (scene.mode === "explore" && anchor.x < bounds.right / 2)
        ? bounds.right - width
        : anchor.x + width + 36 < bounds.right
          ? anchor.x + 36
          : anchor.x - width - 36;
    const y = centered ? (top + bottom) / 2 : anchor.y;
    colTip.style.left = `${Math.max(bounds.left, Math.min(x, bounds.right - width))}px`;
    colTip.style.top = `${Math.max(top, Math.min(y - colTip.offsetHeight / 2, bottom - colTip.offsetHeight))}px`;
  };
  const approach = () => {
    dock(true);
    const phone = innerWidth <= 760;
    scene?.inspectColumn(col, {
      right: phone ? 0 : colTip.offsetWidth + 28,
      bottom: phone ? colTip.offsetHeight + 8 : 0,
    });
  };
  colTip.querySelector<HTMLButtonElement>("[data-zoom]")!.onclick = approach;
  if (zoom) approach();
  else dock(false);
  const buttons = colTip.querySelectorAll<HTMLButtonElement>("[data-shelf]");
  for (const button of buttons) {
    const select = () => {
      if (button.getAttribute("aria-pressed") === "true") return;
      for (const b of buttons) b.setAttribute("aria-pressed", String(b === button));
      scene?.previewShelf(col, Number(button.dataset.shelf));
    };
    button.onpointerenter = select;
    button.onfocus = select;
    button.onclick = select;
  }
  colTip.querySelector<HTMLButtonElement>("[data-close]")!.onclick = closeColumnTip;
}

async function startScene() {
  const host = $("scene");
  const note = $("sceneNote");
  const [mod, cfg] = await Promise.all([
    import("../scene/library"),
    loadShelfConfig().catch(() => FALLBACK_SHELF_CONFIG),
  ]);
  shelfConfig = cfg;
  if (!mod.webglAvailable()) {
    note.textContent = "הדפדפן אינו תומך בתצוגה תלת-ממדית. המיקום מופיע בפרטי הספר.";
    note.hidden = false;
    document.body.classList.add("no-map");
    return;
  }
  scene = await mod.LibraryScene.create(host, shelvesFor);
  const map = scene;
  const columns = [...map.columns.values()].sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  let index = 0;
  map.onColumnClick = (col, zoom) => {
    if (col) index = columns.indexOf(col);
    showColumnTip(col, zoom);
  };
  const indicate = () => {
    const col = columns[index]!;
    map.hoverColumn(col);
    host.setAttribute("aria-label", `עמודה ${colName(col.id)}. עברו בין עמודות בחצים ולחצו Enter להצגת המדפים`);
  };
  // Arrows go from column to column for a reader who came here by keyboard. After a click on the map they move it.
  let byKeyboard = false;
  host.tabIndex = 0;
  host.onfocus = () => {
    byKeyboard = host.matches(":focus-visible");
    if (byKeyboard) indicate();
  };
  host.onblur = () => map.hoverColumn(null);
  host.addEventListener("pointerdown", () => (byKeyboard = false));
  host.onkeydown = (ev) => {
    if (!byKeyboard) return;
    if (ev.key === "Enter") {
      showColumnTip(columns[index]!);
      colTip.querySelector<HTMLButtonElement>("[data-close]")!.focus({ preventScroll: true });
    } else if (ev.key === "ArrowRight" || ev.key === "ArrowLeft") {
      index = (index + (ev.key === "ArrowRight" ? 1 : -1) + columns.length) % columns.length;
      indicate();
    } else return;
    ev.preventDefault();
  };
  scene.onMode = showMode;
  scene.onWhere = showWhere;
  showMode(scene.mode);
  nav.hidden = false;
  showGuide();
  sheet.reportInsets();
  host.classList.add("is-live");
  if (state.detail) renderLocation(true);
}

startScene().catch((err: unknown) => {
  console.error("3D view:", err);
  const note = $("sceneNote");
  note.textContent = "לא ניתן להציג את המפה התלת-ממדית כרגע.";
  note.hidden = false;
  document.body.classList.add("no-map");
});

syncShelves((rows) => {
  const byShelf = latestByShelf(rows);
  latest = new Map([...byShelf].map(([k, v]) => [k.toLowerCase(), v]));
  ranges = toRanges(byShelf);
  renderLocation(!!state.detail && !scene?.hasFocus);
}).catch((err: unknown) => {
  console.error("shelves:", err);
  if (!ranges) {
    shelfLoadFailed = true;
    renderLocation(false);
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
