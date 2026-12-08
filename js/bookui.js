// Book cards (host first, then the works bound inside it) and the book window with its location.

import { escapeHtml, authorLine } from "./common.js";
import { loadLocations, findLocations } from "./location.js";
import { renderLocation } from "./mapview.js";

const SUBS_SHOWN = 3; // works bound inside a book shown before "ועוד N..." (cards and book window)

function tagsHtml(b) {
  const tags = [];
  if (b.publisher || b.year) tags.push(`<span class="tag">${escapeHtml([b.publisher, b.year].filter(Boolean).join(", "))}</span>`);
  if (b.vols) tags.push(`<span class="tag">${b.vols} כרכים</span>`);
  if (b.copies) tags.push(`<span class="tag">${b.copies} עותקים</span>`);
  if (b.notes) tags.push(`<span class="tag has-desc">תיאור הספר</span>`);
  return tags.join("");
}

function subLineHtml(sub) {
  const a = authorLine(sub);
  return `${escapeHtml(sub.title || "ללא כותר")}${a ? ` <span class="sub-author">· ${escapeHtml(a)}</span>` : ""}`;
}

// The list of works bound inside a book, used on cards and in the book window.
// One list that never shows more than SUBS_SHOWN works until the reader opens it.
// Works the search matched always come first (in their original order), also when the list is
// opened; the other works follow in their original order. Nothing is shown twice.
function subbooksHtml(subs, matched) {
  if (!subs.length) return "";
  const indexed = subs.map((s, i) => [s, i]);
  const ordered = [
    ...indexed.filter(([s]) => matched.has(s)),
    ...indexed.filter(([s]) => !matched.has(s)),
  ];

  const hidden = ordered.slice(SUBS_SHOWN);
  const hiddenHits = hidden.filter(([s]) => matched.has(s)).length;
  const count = hidden.length === 1 ? "ועוד ספר כרוך אחד" : `ועוד ${hidden.length} ספרים כרוכים`;
  const more = `${count}${hiddenHits ? ` (מתוכם ${hiddenHits} תואמים)` : ""} ▾`;

  return `<div class="subbooks${hidden.length ? " is-collapsed" : ""}">
    <div class="subbooks-label">כרוכים בו:</div>
    <ul>${ordered.map(([s, i], pos) =>
      `<li data-i="${i}" class="${matched.has(s) ? "is-match" : ""}${pos >= SUBS_SHOWN ? " is-extra" : ""}">${subLineHtml(s)}</li>`).join("")}</ul>
    ${hidden.length ? `<button type="button" class="subbooks-toggle" data-more="${more}" data-less="הצג פחות ▴">${more}</button>` : ""}
  </div>`;
}

// Open/close button and clicks on single works. stopPropagation keeps a card from opening its book window.
function wireSubbooks(container, subs, matched) {
  const toggle = container.querySelector(".subbooks-toggle");
  if (toggle) {
    toggle.addEventListener("click", (e) => {
      e.stopPropagation();
      const box = toggle.closest(".subbooks");
      const collapsed = box.classList.toggle("is-collapsed");
      toggle.textContent = collapsed ? toggle.dataset.more : toggle.dataset.less;
    });
  }
  container.querySelectorAll(".subbooks li").forEach((item) => {
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      openBookModal(subs[Number(item.dataset.i)]);
    });
  });
}

// matched: Set of sub-books that matched the search (marked in the list)
export function renderGroupCard(group, matched = new Set()) {
  const b = group;
  const card = document.createElement("article");
  card.className = "book-card";

  const subs = subbooksHtml(b.subs, matched);

  card.innerHTML = `
    <div class="book-info">
      <h2 class="book-title">${escapeHtml(b.title || "ללא כותר")}</h2>
      ${b.in_book ? `<div class="book-alt">בתוך: ${escapeHtml(b.in_book)}</div>` : ""}
      ${authorLine(b) ? `<div class="book-author">${escapeHtml(authorLine(b))}</div>` : ""}
      ${b.contributors ? `<div class="book-contrib">מחבר נוסף: ${escapeHtml(b.contributors)}</div>` : ""}
      <div class="book-tags">${tagsHtml(b)}</div>
      ${subs}
    </div>
    <span class="code-badge">${escapeHtml(b.code)}</span>
  `;

  card.addEventListener("click", () => openBookModal(b, matched));
  wireSubbooks(card, b.subs, matched);
  return card;
}

// ---- Book window ----

let modal = null;

function ensureModal() {
  if (modal) return modal;
  const wrap = document.createElement("div");
  wrap.className = "modal-backdrop hidden";
  wrap.setAttribute("role", "dialog");
  wrap.setAttribute("aria-modal", "true");
  wrap.innerHTML = `
    <div class="modal-card">
      <div class="modal-header">
        <div>
          <h2 class="modal-title">—</h2>
          <div class="modal-code"></div>
        </div>
        <button type="button" class="close-modal" aria-label="סגור">✕</button>
      </div>
      <div class="modal-main">
        <div class="modal-body"></div>
        <aside class="modal-map">
          <div class="map-tools">
            <span class="map-legend"><i></i>מיקום הספר</span>
            <span class="map-buttons">
              <button type="button" class="map-zoom" hidden>התקרב</button>
              <button type="button" class="map-full">⛶ מסך מלא</button>
            </span>
          </div>
          <div class="map-box"><p class="loc-note">טוען מפה...</p></div>
        </aside>
      </div>
    </div>`;
  document.body.appendChild(wrap);

  // ---- Full-screen map ----
  // Uses the browser's real full screen where it exists; otherwise (e.g. iPhone) the map pane
  // simply covers the whole window. Either way the "is-full" class drives the layout.
  const mapPane = wrap.querySelector(".modal-map");
  const fullBtn = wrap.querySelector(".map-full");
  const isFull = () => mapPane.classList.contains("is-full");
  const setFullLook = (on) => {
    mapPane.classList.toggle("is-full", on);
    fullBtn.textContent = on ? "✕ יציאה ממסך מלא" : "⛶ מסך מלא";
  };
  const enterFull = () => {
    setFullLook(true);
    if (mapPane.requestFullscreen) mapPane.requestFullscreen().catch(() => {});
  };
  const exitFull = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    setFullLook(false);
  };
  fullBtn.addEventListener("click", () => (isFull() ? exitFull() : enterFull()));
  // Leaving the browser's full screen with Esc or a phone gesture
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && isFull()) setFullLook(false);
  });

  const close = () => {
    if (isFull()) exitFull();
    wrap.classList.add("hidden");
  };
  wrap.querySelector(".close-modal").addEventListener("click", close);
  wrap.addEventListener("click", (e) => { if (e.target === wrap) close(); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || wrap.classList.contains("hidden")) return;
    if (isFull()) exitFull();   // first Esc leaves full screen, the next one closes the window
    else close();
  });

  modal = {
    wrap,
    card: wrap.querySelector(".modal-card"),
    title: wrap.querySelector(".modal-title"),
    code: wrap.querySelector(".modal-code"),
    body: wrap.querySelector(".modal-body"),
    mapBox: wrap.querySelector(".map-box"),
    zoomBtn: wrap.querySelector(".map-zoom"),
  };
  return modal;
}

let openToken = 0;

// matched: works inside this book that matched the search (from the card), shown first
export function openBookModal(b, matched = new Set()) {
  const m = ensureModal();
  const host = b.host || b;
  const token = ++openToken;

  m.title.textContent = b.title || "ללא כותר";
  m.code.textContent = b.code;

  const parts = [];
  if (authorLine(b)) parts.push(`<div class="book-author">${escapeHtml(authorLine(b))}</div>`);
  if (b.contributors) parts.push(`<div class="book-contrib">מחבר נוסף: ${escapeHtml(b.contributors)}</div>`);
  if (b.host) {
    parts.push(`<div class="book-alt">כרוך בתוך: <a href="#" class="host-link">${escapeHtml(b.host.title || "")}</a></div>`);
  } else if (b.in_book) {
    parts.push(`<div class="book-alt">בתוך: ${escapeHtml(b.in_book)}</div>`);
  }
  const tags = tagsHtml({ ...b, notes: "" });
  if (tags) parts.push(`<div class="book-tags">${tags}</div>`);
  parts.push(b.notes
    ? `<p class="desc-text">${escapeHtml(b.notes)}</p>`
    : `<p class="no-desc">אין תיאור זמין עבור ספר זה.</p>`);
  if (b.subs && b.subs.length) parts.push(subbooksHtml(b.subs, matched));

  parts.push(`<section class="location"><h3>מיקום בספרייה</h3><div class="loc-content"><p class="loc-note">טוען מיקום...</p></div></section>`);
  m.body.innerHTML = parts.join("");
  m.body.scrollTop = 0;

  const hostLink = m.body.querySelector(".host-link");
  if (hostLink) hostLink.addEventListener("click", (e) => { e.preventDefault(); openBookModal(b.host); });
  if (b.subs && b.subs.length) wireSubbooks(m.body, b.subs, matched);

  // The map pane is shown while loading and hidden if the book has no known location
  m.card.classList.remove("no-map");
  m.mapBox.innerHTML = `<p class="loc-note">טוען מפה...</p>`;
  m.zoomBtn.hidden = true;
  m.wrap.classList.remove("hidden");

  // A work bound inside another book is wherever its host volume is.
  const locBox = m.body.querySelector(".loc-content");
  loadLocations()
    .then(async (data) => {
      if (token !== openToken) return;
      const found = await renderLocation(locBox, { box: m.mapBox, zoomBtn: m.zoomBtn }, data,
        findLocations(data, host.code, host.vols || 0));
      if (token === openToken && !found) m.card.classList.add("no-map");
    })
    .catch(() => {
      if (token !== openToken) return;
      locBox.innerHTML = `<p class="loc-note">לא ניתן לטעון את מפת המדפים כרגע.</p>`;
      m.card.classList.add("no-map");
    });
}
