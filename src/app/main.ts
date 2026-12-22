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
import { token } from "../lib/access";
import { rpc } from "../lib/rest";
import { compressNumbers, escapeHtml, padCode } from "../lib/text";
import type { FlatMap } from "../scene/flat";
import type { LibraryScene } from "../scene/library";
import { nextView, startView, type NavMode } from "../scene/nav-math";
import { CatalogClient } from "./catalog-client";
import {
  alsoHtml,
  cardHtml,
  colName,
  detailHtml,
  englishHtml,
  englishSwitch,
  facetsHtml,
  findRange,
  locHtml,
  nearHtml,
  numberHtml,
  placeHtml,
  placeText,
  rareHtml,
  sectionsHtml,
  skeletonHtml,
  crumbsHtml,
  sectionPath,
  toggleBound,
} from "./render";
import { initMine } from "./mine";
import { initSheet } from "./sheet";
import { seesPlanOnly } from "./kiosk";
import { act, initLoans, showLoanSection } from "./loans";
import { initSignIn, openAbout } from "./sign-in";
import "../lib/test-banner";

// On phones fill the sheet and its scroll buffer without building dozens of unseen cards per keystroke.
const phone = matchMedia("(max-width: 760px)");
const PLACEHOLDERS: Record<SearchMode, string> = {
  all: "שם ספר, מחבר או מספר קטלוגי…",
  title: "שם הספר, למשל: האמונות והדעות",
  author: 'שם המחבר או כינויו, למשל: רש"י',
  code: "מספר קטלוגי, למשל: 230.02",
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = $<HTMLInputElement>("q");
const statusEl = $("status");
const listView = $("listView");
const scopeEl = $("scope");
const listHead = $("listHead");
const results = $("results");
const sentinel = $("sentinel");
const detailView = $("detailView");
const toastEl = $("toast");
const nav = $("nav");
const navHint = $("navHint");
const colTip = $("colTip");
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

/** Numbers on the shelves, what they are called, and the sections they were opened through. */
interface Place {
  range: string;
  label: string;
  steps: string[];
}

/**
 * Storage can be blocked (private mode, embedded views): then nothing is remembered. `forTab` keeps it only while
 * the tab is open.
 */
function stored(key: string, set?: string, forTab = false): string | null {
  try {
    const store = forTab ? sessionStorage : localStorage;
    if (set) store.setItem(key, set);
    return store.getItem(key);
  } catch {
    return null;
  }
}

const VIEW_KEY = "bm.view";
/** The view of an earlier visit, from when the choice outlived the tab: every visit now opens on the model. */
try {
  localStorage.removeItem(VIEW_KEY);
} catch {}
/**
 * The view the reader chose. A search may leave it for a look at the shelf, and closing the book returns to it.
 * It lasts while the tab is open, through reloads; a new visit starts on the 3D model.
 */
let chosenView = startView(params.get("view"), stored(VIEW_KEY, undefined, true));

/** A library computer: the view from above, and no other */
let planOnly = false;

const state = {
  mode: readMode(params),
  sections: [] as Section[],
  /** keys of the open section and, inside it, sub-section */
  open: [] as string[],
  /** what is listed whole, from browsing or from a shelf on the map */
  listed: null as Place | null,
  total: 0,
  shown: 0,
  ready: false,
  detail: null as BookDetail | null,
};

let shelfConfig: ShelfConfig = FALLBACK_SHELF_CONFIG;
let latest = new Map<string, Submission>();
let ranges: ShelfRange[] | null = null;
let shelfLoadFailed = false;
let scene: LibraryScene | FlatMap | null = null;
const shelvesFor = (col: string) => shelfCount(col, shelfConfig);

/** The place in the address, until the sections that name it are loaded. */
let pendingScope: string | null = params.get("in");

// ------------------------------------------------------------------ catalog

const catalog = new CatalogClient(
  (total, sections, fresh) => {
    state.sections = sections;
    const first = !state.ready;
    state.ready = true;
    if (pendingScope !== null) {
      const range = pendingScope;
      pendingScope = null;
      restoreScope(range);
    }
    statusEl.textContent = `${total.toLocaleString()} כותרים בקטלוג`;
    document.body.classList.add("is-ready");
    if (first || fresh) void runSearch(false);
    if (first && pendingBook) void openBook(pendingBook, false);
    else if (fresh && state.detail && !pendingBook) void openBook(state.detail.id, false);
  },
  (sections) => {
    state.sections = sections;
    if (state.ready && !input.value.trim() && !state.listed) void runSearch(false);
  },
  (message, fatal) => {
    console.error("catalog:", message);
    if (fatal) {
      state.ready = false;
      searchSeq++;
      bookSeq++;
    }
    if (state.ready) statusEl.textContent = "מוצג הקטלוג השמור";
    else {
      statusEl.textContent = "הקטלוג לא נטען";
      results.innerHTML = `<p class="empty">לא ניתן לטעון את הקטלוג כרגע.<br><span class="muted">בדקו את החיבור ונסו שוב.</span><br>
        <button type="button" class="wide-search" data-reload>ניסיון נוסף</button></p>`;
      document.body.classList.add("is-ready");
    }
  },
  () => document.body.classList.add("can-mark"),
);

// ------------------------------------------------------------------ search + browse

let searchSeq = 0;
let depth = 0;

/** Going deeper enters from the left, the way the arrows point, and going back from the right. */
function showFlow() {
  const now = state.open.length + (state.listed ? 1 : 0);
  if (now === depth) delete results.dataset.flow;
  else results.dataset.flow = now > depth ? "deeper" : "back";
  depth = now;
  listView.classList.remove("is-back");
}

/** Where typed words are searched: the listed sub-section or shelf, or else the open section. */
function scope(): Place | null {
  if (state.listed) return state.listed;
  const open = sectionPath(state.sections, state.open).findLast((s) => s.range);
  return open ? { range: open.range!, label: open.label, steps: [] } : null;
}

/** What is inside the scope, to count results in. */
function partsOfScope(): Section[] {
  if (state.listed) return [];
  const open = sectionPath(state.sections, state.open).at(-1);
  return (open ? open.children! : state.sections).filter((s) => s.range);
}

/** A section to browse, or one that only lists its books. */
function enter(s: Section) {
  if (s.children) state.open = [...state.open, s.key];
  else {
    const steps = sectionPath(state.sections, state.open).map((x) => x.label);
    state.listed = { range: s.range!, label: s.label, steps };
  }
}

/** The address holds only the range; its name and place come from the sections. */
function restoreScope(range: string | null) {
  state.open = [];
  state.listed = null;
  if (!range) return;
  const found = findRange(state.sections, range);
  if (found) {
    state.open = found.keys;
    enter(found.at);
  } else if (/^\d{3}(\.\d+)?(-\d{3}(\.\d+)?)?$/.test(range))
    state.listed = { range, label: `מספרים ${range}`, steps: [] };
}

function showScope(within: Place | null, text: boolean) {
  input.placeholder = within && state.mode !== "code" ? `חיפוש בתוך ${within.label}…` : PLACEHOLDERS[state.mode];
  scopeEl.hidden = !within || !text;
  scopeEl.innerHTML = scopeEl.hidden
    ? ""
    : `<button type="button" aria-label="בתוך ${escapeHtml(within!.label)}. לחיצה מרחיבה לכל הספרייה">
        <span>בתוך: ${escapeHtml(within!.label)}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>`;
}

const ask = (q: string, offset: number) => {
  const first = offset === 0 && !!q;
  return catalog.search({
    q,
    mode: state.mode,
    scope: scope()?.range ?? null,
    among: first ? partsOfScope().map((s) => s.range!) : [],
    offset,
    limit: phone.matches ? 12 : 40,
  });
};

const booksText = (n: number) => (n === 1 ? "כותר אחד" : `${n.toLocaleString()} כותרים`);

async function runSearch(resetScroll = true) {
  const q = input.value.trim();
  syncUrl();
  if (!state.ready) {
    if (document.body.classList.contains("is-ready")) return;
    results.innerHTML = skeletonHtml();
    return;
  }
  const seq = ++searchSeq;
  $("about").hidden = !!q || !!state.listed || !!state.open.length; // at the end of the first list only
  state.total = state.shown = 0;
  const within = scope();
  if (!q && !state.listed) {
    if (resetScroll) listView.scrollTop = 0;
    results.innerHTML = sectionsHtml(state.sections, state.open);
    showScope(within, false);
    showFlow();
    listHead.textContent = state.open.length ? "" : "עיון לפי מדורים";
    results.dataset.kind = "browse";
    return;
  }
  const parts = partsOfScope();
  const { total, items, all, counts, number, byNumber, also, hints } = await ask(q, 0);
  if (seq !== searchSeq) return;
  if (resetScroll) listView.scrollTop = 0;
  state.total = total;
  state.shown = items.length;
  results.dataset.kind = "results";
  showFlow();
  showScope(within, !!q && !byNumber);
  const cards = items.map(cardHtml).join("");
  if (!q) {
    listHead.textContent = total ? booksText(total) : "";
    const { steps, label } = state.listed!;
    results.innerHTML = crumbsHtml([...steps, label]) + (cards || `<p class="empty">אין כאן כותרים.</p>`);
  } else if (number) {
    listHead.textContent = total
      ? `${total === 1 ? "נמצא" : "נמצאו"} ${booksText(total)}${within ? " בכל הספרייה" : ""}`
      : "";
    const none = total || number.full ? "" : emptyHtml(q);
    results.innerHTML = numberHtml(number, total) + cards + none + nearHtml(number);
  } else {
    const outside = within && !byNumber ? all - total : 0;
    listHead.textContent = total
      ? `${total === 1 ? "נמצא" : "נמצאו"} ${booksText(total)}${outside ? `, ועוד ${outside.toLocaleString()} מחוץ למדור` : ""}`
      : "";
    const matches = total
      ? (byNumber ? "" : facetsHtml(parts, counts)) + cards
      : outside
        ? `<p class="empty">לא נמצאו כותרים עבור “${escapeHtml(q)}” בתוך ${escapeHtml(within!.label)}.<br>
            <button type="button" class="wide-search" data-everywhere>הצגת ${booksText(outside)} בשאר הספרייה</button></p>`
        : emptyHtml(q);
    results.innerHTML = alsoHtml(also, hints) + matches;
  }
  watchEnd();
}

/** A short batch may leave the end of the list in view: look at it afresh after each one. */
function watchEnd() {
  more.unobserve(sentinel);
  if (state.shown < state.total) more.observe(sentinel);
}

const emptyHtml = (q: string) =>
  `<p class="empty">לא נמצאו כותרים עבור “${escapeHtml(q)}”.<br><span class="muted">נסו מילה אחרת או חיפוש לפי מחבר.</span></p>`;

/** The same words, in the whole library. */
function searchEverywhere() {
  state.open = [];
  state.listed = null;
  void runSearch();
}

async function loadMore() {
  if (!state.ready || state.shown >= state.total) return;
  const seq = searchSeq;
  const offset = state.shown;
  const { items } = await ask(input.value.trim(), offset);
  if (seq !== searchSeq || offset !== state.shown) return;
  results.insertAdjacentHTML("beforeend", items.map((b, i) => cardHtml(b, i)).join(""));
  state.shown += items.length;
  watchEnd();
}

const more = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void loadMore(), {
  root: listView,
  rootMargin: phone.matches ? "300px" : "600px",
});

function setMode(mode: SearchMode) {
  state.mode = mode;
  document.querySelectorAll<HTMLButtonElement>("#modes [data-mode]").forEach((b) => {
    b.setAttribute("aria-checked", String(b.dataset.mode === mode));
  });
  showScope(scope(), !scopeEl.hidden);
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
  if (toggleBound(t)) return;
  const card = t.closest<HTMLElement>("[data-id]");
  if (card) return void openBook(card.dataset.id!);
  const depth = t.closest<HTMLElement>("[data-depth]");
  if (depth) {
    state.open = state.open.slice(0, Number(depth.dataset.depth));
    state.listed = null;
    input.value = "";
    return void runSearch();
  }
  const top = t.closest<HTMLElement>("[data-go]");
  if (top) {
    state.open = [...state.open, top.dataset.go!];
    return void runSearch();
  }
  const leaf = t.closest<HTMLElement>("[data-range]");
  if (leaf) {
    const steps = sectionPath(state.sections, state.open).map((s) => s.label);
    return listRange({ range: leaf.dataset.range!, label: leaf.dataset.label!, steps });
  }
  const facet = t.closest<HTMLElement>("[data-facet]");
  if (facet) {
    enter(partsOfScope()[Number(facet.dataset.facet)]!);
    return void runSearch();
  }
  const query = t.closest<HTMLElement>("[data-query]");
  if (query) {
    input.value = query.dataset.query!;
    return void runSearch();
  }
  if (t.closest("[data-everywhere]")) searchEverywhere();
  if (t.closest("[data-reload]")) location.reload();
});

scopeEl.addEventListener("click", (ev) => {
  if (!(ev.target as HTMLElement).closest("button")) return;
  searchEverywhere();
  input.focus();
});

/** Lists every book in a place. The search box stays empty and free, and then searches inside it. */
function listRange(place: Place) {
  if (state.detail) closeDetail(false);
  state.listed = place;
  input.value = "";
  void runSearch();
}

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
  // inApp: the entry before this one is ours, so closing the book may go back to it
  if (push) history.pushState({ book: id, inApp: true }, "", urlFor(id));
  else history.replaceState({ ...history.state, book: id }, "", urlFor(id));
  state.detail = book;
  // The keyboard's place is on the card or link that opened the book: both are about to go
  const keyboard = !!document.querySelector("#listView :focus-visible, #detailView :focus-visible");
  detailView.innerHTML = detailHtml(book);
  detailView.hidden = false;
  listView.hidden = true;
  if (keyboard) detailView.querySelector<HTMLElement>("[data-action=back]")!.focus();
  if (scroll) detailView.querySelector<HTMLElement>(".detail-scroll")!.scrollTop = scroll;
  document.title = `${book.title} · קטלוג הספרייה`;
  void showLoanSection(book);
  if (!refreshing) sheet.half();
  renderLocation(true);
}

function closeDetail(viaHistory = true) {
  bookSeq++;
  pendingBook = null;
  if (!state.detail) return;
  const card = detailView.querySelector(":focus-visible") && `[data-id="${CSS.escape(state.detail.id)}"]`;
  state.detail = null;
  detailView.hidden = true;
  listView.classList.add("is-back"); // the list itself returns, its rows do not enter one by one again
  listView.hidden = false;
  if (card) results.querySelector<HTMLElement>(card)?.focus(); // back to the keyboard's place in the list
  document.title = "קטלוג הספרייה";
  const zoomed = scene?.hasFocus && chosenView === "plan";
  scene?.clearFocus();
  if (zoomed || scene?.mode !== chosenView) scene?.show(chosenView);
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
  if (b.rare) {
    currentHits = [];
    body.innerHTML = rareHtml();
    // Not left standing at the shelf of the book before
    const stood = scene?.hasFocus;
    scene?.clearFocus();
    if (stood) scene?.show(chosenView);
    return;
  }
  if (b.english) {
    currentHits = [];
    body.innerHTML = englishHtml() + englishSwitch(true);
    if (fly) focusEnglish();
    return;
  }
  if (shelfLoadFailed) {
    body.innerHTML = `<p class="muted">לא ניתן לטעון את מפת המדפים כרגע.</p>`;
    return;
  }
  if (!ranges) return;
  const { hits, missingVols } = findLocations(ranges, b.shelfCode, b.shelfVols);
  currentHits = hits;
  body.innerHTML = locHtml(hits, missingVols, shelvesFor, b.place) + englishSwitch(false);
  if (!fly) return;
  if (!phone.matches || !scene || !hits.length) return focusHits(hits);
  // The sheet paints its first frame before the route is worked out and the shelf is drawn
  requestAnimationFrame(() =>
    setTimeout(() => {
      if (state.detail === b && currentHits === hits) focusHits(hits);
    }),
  );
}

/** The columns of the books in English, all their shelves. */
function focusEnglish() {
  colTip.hidden = true;
  const hits = ["n1", "n2", "n3"].flatMap((col) =>
    Array.from({ length: shelvesFor(col) }, (_, i) => ({ col, shelf: i + 1, vols: [] })),
  );
  scene?.focus(hits, "ספרים באנגלית · N1-N3");
}

async function markEnglish(toggle: HTMLElement) {
  const book = state.detail;
  if (!book || toggle.ariaDisabled) return;
  const on = toggle.ariaChecked !== "true";
  // It moves under the finger, and back if the answer is no
  toggle.ariaChecked = String(on);
  toggle.ariaDisabled = "true";
  const res = await act((person) =>
    rpc<{ error?: string }>("mark_english", { p_token: token(), p_person: person, p_book: Number(book.id), p_on: on }),
  );
  toggle.ariaDisabled = null;
  if (!res) return void (toggle.ariaChecked = String(!on));
  toast(on ? "סומן כספר באנגלית. תודה!" : "הסימון בוטל");
  catalog.refresh();
  if (state.detail?.id !== book.id) return;
  state.detail = { ...state.detail, english: on };
  const held = document.activeElement === toggle;
  renderLocation(true);
  if (held) detailView.querySelector<HTMLElement>(".english")?.focus({ preventScroll: true, focusVisible: false });
}

function focusHits(hits: ShelfHit[]) {
  colTip.hidden = true;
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
  if (toggleBound(t)) return;
  const english = t.closest<HTMLElement>(".english");
  if (english) return void markEnglish(english);
  if (t.closest("[data-show-english]")) {
    sheet.half();
    return focusEnglish();
  }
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
  const link = new URL(location.href);
  if (!planOnly) link.searchParams.set("view", chosenView);
  const url = link.href;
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
  const range = pendingScope ?? scope()?.range;
  if (range) p.set("in", range);
  if (book) p.set("book", book);
  // The overview goes without saying, unless this device would open in another view; a library computer has only one
  if (!planOnly && (chosenView !== "overview" || startView(null, stored(VIEW_KEY, undefined, true)) !== "overview"))
    p.set("view", chosenView);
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
  const range = url.get("in");
  const moved = range !== (pendingScope ?? scope()?.range ?? null);
  const searched = moved || q !== input.value.trim() || mode !== state.mode;
  if (searched) {
    if (moved && state.ready) restoreScope(range);
    else if (moved) pendingScope = range;
    input.value = q;
    setMode(mode);
  }
  if (id) void openBook(id, false);
  else closeDetail(false);
  if (searched) void runSearch();
  else syncUrl(); // the entry may name a view chosen before this one
});

document.addEventListener("keydown", (ev) => {
  if (ev.key === "/" && document.activeElement !== input) {
    ev.preventDefault();
    input.focus();
    input.select();
  } else if (ev.key === "Escape") {
    if (!guide.hidden) closeGuide();
    else if (!colTip.hidden) colTip.hidden = true;
    else if (navViews.hasAttribute("data-open")) closeViewMenu();
    else if (state.detail) closeDetail();
    else if (input.value) {
      input.value = "";
      void runSearch();
    } else if (state.listed) {
      state.listed = null;
      void runSearch();
    } else if (state.open.length) {
      state.open = state.open.slice(0, -1);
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
  }, 3200);
}

// ------------------------------------------------------------------ map controls

type Input = "touch" | "trackpad" | "mouse";
let device: Input = matchMedia("(pointer: fine)").matches ? "trackpad" : "touch";

function updateHints(mode: NavMode) {
  const [move, zoom, turn] = {
    mouse: ["גררו להזזה", "גלגלו לזום", "החזיקו Shift והזיזו את העכבר לסיבוב"],
    trackpad: ["החליקו בשתי אצבעות להזזה", "צבטו לזום", "החזיקו Shift והזיזו את הסמן לסיבוב"],
    touch: ["גררו להזזה", "צבטו לזום", "סובבו בשתי אצבעות"],
  }[device];
  navHint.textContent = [move, zoom, ...(mode === "plan" ? [] : [turn])].join(", ");
}

$("scene").addEventListener("mapinput", (ev) => {
  const { detail } = ev as CustomEvent<"wheel" | "pan" | "pinch" | "touch">;
  const next = detail === "touch" ? "touch" : detail === "wheel" ? "mouse" : "trackpad";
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
  if (planOnly) return;
  chosenView = mode;
  stored(VIEW_KEY, mode, true);
  syncUrl();
  scene?.show(mode);
}

function setTool(tool: "pan" | "orbit") {
  nav.dataset.tool = tool;
  navTool.title = tool === "pan" ? "מעבר לכפתורי סיבוב" : "מעבר לכפתורי הזזה";
  navTool.setAttribute("aria-label", navTool.title);
}

let hintTimer = 0;
function showMode(mode: NavMode) {
  colTip.hidden = true;
  nav.dataset.mode = $("scene").dataset.view = mode;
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
  } else if (action === "tool") setTool(nav.dataset.tool === "pan" ? "orbit" : "pan");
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

function showGuide() {
  if (stored(GUIDE_SEEN) || state.detail) return;
  guide.hidden = false;
  // A dialog takes the keyboard, unless a search is already being typed
  if (document.activeElement === document.body) $("guideOk").focus({ preventScroll: true, focusVisible: false });
}

function closeGuide() {
  if (guide.hidden || guide.classList.contains("out")) return;
  stored(GUIDE_SEEN, "1");
  guide.classList.add("out");
  setTimeout(() => (guide.hidden = true), 250);
}

$("guideOk").addEventListener("click", closeGuide);
// Reaching for the map is as good as "got it"
$("scene").addEventListener("pointerdown", closeGuide);
nav.addEventListener("pointerdown", closeGuide);
$("panel").addEventListener("focusin", closeGuide);
// The explanation over the volumes field needs a place above the bar
detailView.addEventListener("focusin", (ev) => {
  const help = (ev.target as Element).closest(".borrow form")?.querySelector<HTMLElement>(".vol-help");
  if (help && (ev.target as Element).matches("input")) sheet.makeRoom(help.offsetHeight + 100);
});

// ------------------------------------------------------------------ 3D + shelves

const sheet = initSheet($("panel"), $("grabber"), (right, bottom) => {
  colTip.hidden = true;
  scene?.setInsets(right, bottom);
  // the guide centres itself in the canvas left free
  document.documentElement.style.setProperty("--free-r", `${right}px`);
  document.documentElement.style.setProperty("--free-b", `${bottom}px`);
});

function showColumnTip(col: { id: string } | null, at: { x: number; y: number }) {
  if (!col) return void (colTip.hidden = true);
  const rows = Array.from({ length: shelvesFor(col.id) }, (_, i) => {
    const r = latest.get(`${col.id}|${i + 1}`);
    const text = !r
      ? `<span class="muted">לא מופה</span>`
      : r.status === "indexed"
        ? `<button type="button" class="link" data-shelf="${i + 1}" title="הספרים במדף"><bdi dir="ltr">${escapeHtml(padCode(r.start_code))} - ${escapeHtml(padCode(r.end_code))}</bdi></button>`
        : `<span class="muted">${r.status === "empty" ? "ריק" : "לא מקוטלג"}</span>`;
    return `<li><span>מדף ${i + 1}</span>${text}</li>`;
  }).join("");
  colTip.innerHTML = `<div class="col-tip-head"><strong>עמודה <bdi dir="ltr">${escapeHtml(colName(col.id))}</bdi></strong>
    <button type="button" class="icon-btn" data-close aria-label="סגירה"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button></div>
    <ul>${rows}</ul>`;
  colTip.dataset.col = col.id;
  colTip.hidden = false;
  // Keep the list and its close button clear of the place name above and the controls below.
  const bounds = nav.getBoundingClientRect();
  const top = bounds.top + 52;
  const bottom = bounds.bottom - 80;
  colTip.style.maxHeight = `${bottom - top}px`;
  const { offsetWidth: w, offsetHeight: h } = colTip;
  colTip.style.left = `${Math.max(bounds.left, Math.min(at.x - w / 2, bounds.right - w))}px`;
  colTip.style.top = `${Math.max(top, Math.min(at.y - h - 12, bottom - h))}px`;
}

colTip.addEventListener("click", (ev) => {
  const t = ev.target as Element;
  if (t.closest("[data-close]")) colTip.hidden = true;
  const shelf = t.closest<HTMLElement>("[data-shelf]")?.dataset.shelf;
  const r = shelf && latest.get(`${colTip.dataset.col}|${shelf}`);
  if (!r) return;
  colTip.hidden = true;
  state.open = [];
  listRange({
    range: `${padCode(r.start_code)}-${padCode(r.end_code)}`,
    label: `${placeText(colTip.dataset.col!)}, מדף ${shelf}`,
    steps: [],
  });
  sheet.half();
});

$("mapWait")
  .querySelector("button")!
  .addEventListener("click", () => location.reload());

/** A library computer that cannot draw the model still shows the plan, as a drawing. */
async function startFlat(host: HTMLElement) {
  const { FlatMap } = await import("../scene/flat");
  const flat = new FlatMap(host, shelvesFor);
  flat.onColumnClick = showColumnTip;
  scene = flat;
  document.body.classList.add("flat-map");
  nav.dataset.mode = host.dataset.view = "plan";
  nav.hidden = false;
  showGuide();
  sheet.reportInsets();
  host.classList.add("is-live");
  if (state.detail) renderLocation(true);
}

async function startScene() {
  const host = $("scene");
  const note = $("sceneNote");
  const config = loadShelfConfig().catch(() => FALLBACK_SHELF_CONFIG);
  const [mod, cfg, locked] = await Promise.all([import("../scene/library"), config, seesPlanOnly()]);
  shelfConfig = cfg;
  if (locked) {
    chosenView = "plan";
    planOnly = true;
    document.body.classList.add("plan-only");
    syncUrl();
  }
  if (!mod.webglAvailable()) {
    if (locked) return startFlat(host);
    note.textContent = "הדפדפן אינו תומך בתצוגה תלת-ממדית. המיקום מופיע בפרטי הספר.";
    note.hidden = false;
    document.body.classList.add("no-map");
    return;
  }
  const model = await mod.LibraryScene.create(host, shelvesFor);
  scene = model;
  model.onColumnClick = showColumnTip;
  model.onMode = showMode;
  model.onWhere = showWhere;
  model.onLost = (lost) => {
    host.classList.toggle("is-lost", lost);
    $("mapWait").hidden = !lost;
  };
  if (chosenView !== "overview") scene.show(chosenView, false);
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

initSignIn($<HTMLButtonElement>("signIn"), (id) => void openBook(id));
$("about").addEventListener("click", openAbout);
initMine($("mine"));
initLoans(detailView, () => state.detail, toast);
input.value = params.get("q") || "";
setMode(state.mode);
void runSearch();
document.body.classList.add("is-up"); // the panel shows grey rows while the catalog loads: no need to cover it
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  addEventListener("load", () => void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`));
  // A new deploy's worker takes over: reload once so the page and its files match
  if (navigator.serviceWorker.controller)
    navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
}
