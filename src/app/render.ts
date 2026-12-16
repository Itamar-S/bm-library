// HTML for result cards, browse sections and the book page. Every value goes through escapeHtml.

import type { ShelfHit } from "../lib/shelves";
import type { BookCard, BookDetail, Section } from "../lib/types";
import { SECTION_NAMES } from "../lib/sections";
import { compressNumbers, escapeHtml as e } from "../lib/text";

/** Numbers like "1-17" stay left-to-right inside Hebrew text. */
const ltr = (s: string | number) => `<bdi dir="ltr">${e(s)}</bdi>`;
export const colName = (col: string) => col.toUpperCase();

/** "f10" in plain words: row F, column 10. Bold marks the parts to look for on the signs. */
export function placeHtml(col: string): string {
  const m = /^([a-z]+)(\d+)$/i.exec(col);
  return m
    ? `שורה <b>${ltr(m[1]!.toUpperCase())}</b>, עמודה <b>${ltr(m[2]!)}</b>`
    : `עמודה <b>${ltr(colName(col))}</b>`;
}

/** The same, as plain text for labels in the 3D view. */
export const placeText = (col: string, sep = ", ") => {
  const m = /^([a-z]+)(\d+)$/i.exec(col);
  return m ? `שורה ${m[1]!.toUpperCase()}${sep}עמודה ${m[2]}` : `עמודה ${colName(col)}`;
};

function chips(b: BookCard): string {
  const out: string[] = [];
  if (b.meta) out.push(e(b.meta));
  if (b.vols) out.push(`${ltr(b.vols)} כרכים`);
  if (b.copies) out.push(`${ltr(b.copies)} עותקים`);
  return out.map((c) => `<span class="chip">${c}</span>`).join("");
}

const RARE_CHIP = `<span class="chip chip-rare">ספר נדיר</span>`;

export function cardHtml(b: BookCard, i: number): string {
  const subs = b.subs.length
    ? `<span class="card-subs">כרוכים בו: ${b.subs
        .map((s) => (s.match ? `<mark>${e(s.title)}</mark>` : e(s.title)))
        .join(" · ")}</span>`
    : "";
  return `<button type="button" class="card" data-id="${e(b.id)}" style="--i:${Math.min(i, 12)}">
    <span class="card-main">
      <span class="card-title">${e(b.title)}</span>
      ${b.author ? `<span class="card-author">${e(b.author)}</span>` : ""}
      ${b.inBook ? `<span class="card-alt">בתוך: ${e(b.inBook)}</span>` : ""}
      <span class="chips">${chips(b)}${b.rare ? RARE_CHIP : ""}${b.hasNotes ? `<span class="chip chip-gold">תיאור</span>` : ""}</span>
      ${subs}
    </span>
    <span class="code" title="מספר מיון">${ltr(b.code)}</span>
  </button>`;
}

const range = (key: string) => (key.length === 3 ? `${key}-${Number(key) + 99}` : `${key}0-${key}9`);

function sectionRow(s: Section, i: number, attr: string): string {
  return `<button type="button" class="sec" ${attr}="${e(s.key)}" style="--i:${Math.min(i, 12)}">
    <span class="sec-name">${e(s.label)}</span>
    <span class="sec-meta"><span>${ltr(s.count.toLocaleString())} ספרים</span><span aria-hidden="true">·</span><span>מיון ${ltr(range(s.key))}</span></span>
    <svg class="sec-go" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg>
  </button>`;
}

/** Empty search: the library's sections, then the sub-sections of the open one. */
export function sectionsHtml(sections: Section[], open: string | null): string {
  const top = open ? sections.find((s) => s.key === open) : null;
  if (top) {
    return `<div class="crumbs"><button type="button" class="link" data-top="">כל המדורים</button><span aria-hidden="true">/</span><span>${e(top.label)}</span></div>
      <div class="sec-list">${(top.children || []).map((s, i) => sectionRow(s, i, "data-code")).join("")}</div>`;
  }
  return `<div class="sec-list">${sections.map((s, i) => sectionRow(s, i, "data-top")).join("")}</div>`;
}

export function skeletonHtml(n = 6): string {
  return Array.from(
    { length: n },
    () => `<div class="card skeleton"><span></span><span></span><span></span></div>`,
  ).join("");
}

export function detailHtml(b: BookDetail): string {
  const facts: [string, string | undefined][] = [
    ["הוצאה", b.meta],
    ["עיר", b.city],
    ["כרכים", b.vols ? String(b.vols) : undefined],
    ["עותקים", b.copies ? String(b.copies) : undefined],
  ];
  const factHtml = facts
    .filter(([, v]) => v)
    .map(([k, v]) => `<div><dt>${k}</dt><dd>${e(v)}</dd></div>`)
    .join("");
  const host = b.host
    ? `<p class="detail-alt">כרוך בתוך <button type="button" class="link" data-open="${e(b.host.id)}">${e(b.host.title)}</button></p>`
    : b.inBook
      ? `<p class="detail-alt">בתוך: ${e(b.inBook)}</p>`
      : "";
  const subs = b.subs.length
    ? `<div class="detail-subs"><h3>כרוכים בו</h3><ul>${b.subs
        .map(
          (s) =>
            `<li><button type="button" class="link" data-open="${e(s.id)}">${e(s.title)}</button>${s.author ? ` <span class="muted">· ${e(s.author)}</span>` : ""}</li>`,
        )
        .join("")}</ul></div>`
    : "";

  return `<div class="detail-bar">
      <button type="button" class="icon-btn" data-action="back" aria-label="חזרה לתוצאות" title="חזרה לתוצאות">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
      </button>
      <button type="button" class="icon-btn" data-action="share" aria-label="שיתוף קישור לספר" title="שיתוף קישור לספר">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4m0 0L8 8m4-4 4 4M5 13v6h14v-6" /></svg>
      </button>
    </div>
    <div class="detail-scroll">
      <span class="code code-lg">מספר מיון ${ltr(b.code)}</span>
      ${b.rare ? RARE_CHIP : ""}
      <h2 class="detail-title">${e(b.title)}</h2>
      ${b.author ? `<p class="detail-author">${e(b.author)}</p>` : ""}
      ${b.contributors ? `<p class="detail-alt">מחבר נוסף: ${e(b.contributors)}</p>` : ""}
      ${host}
      <section class="loc" id="loc"><h3>מיקום בספרייה</h3><div class="loc-body">${locLoadingHtml()}</div></section>
      ${factHtml ? `<dl class="facts">${factHtml}</dl>` : ""}
      ${b.notes ? `<p class="notes">${e(b.notes)}</p>` : ""}
      ${subs}
    </div>`;
}

/** Instead of shelves, for a book that is not on them. */
export const rareHtml = () => `<p class="loc-rare"><b>נמצא בארון הספרים הנדירים.</b> לקבלת גישה פנו לספרן.</p>`;

const locLoadingHtml = () => `<div class="loc-card skeleton"><span></span><span></span></div>`;

export function locHtml(
  hits: ShelfHit[],
  missingVols: number[],
  shelvesFor: (col: string) => number,
  code: string,
): string {
  if (!hits.length) return `<p class="muted">המיקום של ספר זה עדיין לא מופה.</p>`;
  const name = SECTION_NAMES[String(Math.floor(parseInt(code, 10) / 100) * 100)];
  const section = name ? `<p class="loc-section">במדור <b>${e(name)}</b></p>` : "";
  const cards = hits
    .map((h, i) => {
      const n = Math.max(shelvesFor(h.col), h.shelf);
      const bars = Array.from({ length: n }, (_, k) => `<i class="${k + 1 === h.shelf ? "on" : ""}"></i>`).join("");
      return `<button type="button" class="loc-card" data-hit="${i}" aria-label="הצגה במפה: ${e(placeText(h.col))}, מדף ${h.shelf} מלמעלה">
        <span class="loc-shelves" aria-hidden="true">${bars}</span>
        <span class="loc-text">
          <span class="loc-col">${placeHtml(h.col)}</span>
          <span class="loc-shelf">מדף ${ltr(h.shelf)} <span class="muted">מלמעלה, מתוך ${ltr(n)}</span></span>
          ${h.vols.length ? `<span class="muted">כרכים ${ltr(compressNumbers(h.vols))}</span>` : ""}
        </span>
        <span class="loc-go"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" /><circle cx="12" cy="10" r="2.3" /></svg>הצגה במפה</span>
      </button>`;
    })
    .join("");
  const missing = missingVols.length
    ? `<p class="muted">כרכים ${ltr(compressNumbers(missingVols))}: מיקום לא ידוע</p>`
    : "";
  return `${section}<div class="loc-cards">${cards}</div>${missing}`;
}
