// HTML for result cards, browse sections and the book page. Every value goes through escapeHtml.

import type { Also } from "../lib/referrals";
import type { ShelfHit } from "../lib/shelves";
import type { BookCard, BookDetail, Section } from "../lib/types";
import { compressNumbers, escapeHtml as e } from "../lib/text";
import type { SearchResult } from "./protocol";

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

/** A short list stays whole; a longer one shows this many and a button for the rest. */
const BOUND_SHOWN = 3;

/** The works bound in a volume, those that match the search first. `attr` is what opens one. */
function boundHtml(subs: BookCard["subs"], attr: "data-id" | "data-open"): string {
  if (!subs.length) return "";
  const list = [...subs.filter((s) => s.match), ...subs.filter((s) => !s.match)];
  const shown = list.length > BOUND_SHOWN + 1 ? BOUND_SHOWN : list.length;
  const items = list.map(
    (
      s,
      i,
    ) => `<li${i < shown ? "" : " hidden"}><button type="button" class="bound-item${s.match ? " found" : ""}" ${attr}="${e(s.id)}">
        <span>${s.match ? `<mark>${e(s.title)}</mark>` : e(s.title)}</span>${s.author ? ` <small>${e(s.author)}</small>` : ""}</button></li>`,
  );
  const rest = list.length - shown;
  const more = rest
    ? `<button type="button" class="bound-more" data-more aria-expanded="false">עוד ${ltr(rest)}</button>`
    : "";
  return `<div class="bound" data-shown="${shown}"><span class="bound-head">באותו כרך</span><ul>${items.join("")}</ul>${more}</div>`;
}

/** Opens or closes the rest of a list of bound works. Returns whether the click was for that. */
export function toggleBound(target: Element): boolean {
  const button = target.closest<HTMLButtonElement>("[data-more]");
  const box = button?.closest<HTMLElement>(".bound");
  if (!button || !box) return false;
  const open = button.getAttribute("aria-expanded") !== "true";
  const items = [...box.querySelectorAll("li")];
  const shown = Number(box.dataset.shown);
  items.forEach((li, i) => (li.hidden = !open && i >= shown));
  button.setAttribute("aria-expanded", String(open));
  button.innerHTML = open ? "פחות" : `עוד ${ltr(items.length - shown)}`;
  // Closing a long list: stay at the book, not where the list used to be
  if (!open) (box.closest(".card") ?? box).scrollIntoView({ block: "nearest" });
  return true;
}

export function cardHtml(b: BookCard, i: number): string {
  return `<div class="card" style="--i:${Math.min(i, 12)}"><button type="button" class="card-open" data-id="${e(b.id)}">
    <span class="card-main">
      <span class="card-title">${e(b.title)}</span>
      ${b.author ? `<span class="card-author">${e(b.author)}</span>` : ""}
      ${b.inBook ? `<span class="card-alt">בתוך: ${e(b.inBook)}</span>` : ""}
      <span class="chips">${chips(b)}${b.rare ? RARE_CHIP : ""}${b.hasNotes ? `<span class="chip chip-gold">תיאור</span>` : ""}</span>
    </span>
    <span class="code" title="מספר קטלוגי">${ltr(b.code)}</span>
  </button>${boundHtml(b.subs, "data-id")}</div>`;
}

function sectionRow(s: Section, i: number, nested: boolean): string {
  const attr = s.children ? `data-go="${e(s.key)}"` : `data-range="${e(s.range)}" data-label="${e(s.label)}"`;
  // A divided sub-section says what else is in it; its first part usually shares its name
  const inside = nested && s.range && s.children ? s.children.slice(1).map((c) => c.label) : [];
  return `<button type="button" class="sec" ${attr} style="--i:${Math.min(i, 12)}">
    <span class="sec-name">${e(s.label)}</span>
    <span class="sec-meta">${ltr(s.count.toLocaleString())} כותרים</span>
    ${s.range ? `<span class="sec-range"><span class="sr-only">מספרים </span>${ltr(s.range)}</span>` : ""}
    ${inside.length ? `<span class="sec-inside">כולל גם: ${e(inside.join(" · "))}</span>` : ""}
  </button>`;
}

/** The way back: each step is how deep to go. */
export function crumbsHtml(steps: string[]): string {
  const all = ["כל המדורים", ...steps];
  return `<div class="crumbs">${all
    .map((name, i) =>
      i < all.length - 1
        ? `<button type="button" class="link" data-depth="${i}">${e(name)}</button><span aria-hidden="true">/</span>`
        : `<span>${e(name)}</span>`,
    )
    .join("")}</div>`;
}

/** The sections along a path of keys. Stops where a key is gone, after the librarian changed things. */
export function sectionPath(sections: Section[], keys: string[]): Section[] {
  const path: Section[] = [];
  let list: Section[] | undefined = sections;
  for (const key of keys) {
    const next: Section | undefined = list?.find((s) => s.key === key && s.children);
    if (!next) break;
    path.push(next);
    list = next.children;
  }
  return path;
}

/** Where a range from the address bar is: the keys of what contains it, and itself. */
export function findRange(
  sections: Section[],
  range: string,
  keys: string[] = [],
): { keys: string[]; at: Section } | null {
  for (const s of sections) {
    if (s.range === range) return { keys, at: s };
    const inside = s.children && findRange(s.children, range, [...keys, s.key]);
    if (inside) return inside;
  }
  return null;
}

/** Where the results are, the most first. Each narrows the search to its section. */
export function facetsHtml(sections: Section[], counts: number[]): string {
  const found = sections.map((s, i) => ({ s, i, count: counts[i] ?? 0 })).filter((f) => f.count);
  if (found.length < 2) return "";
  // Some sub-sections share a name; their numbers tell them apart.
  const twin = (s: Section) => sections.filter((x) => x.label === s.label).length > 1;
  return `<div class="facets" role="group" aria-label="צמצום למדור">${found
    .toSorted((a, b) => b.count - a.count)
    .map(
      ({ s, i, count }) =>
        `<button type="button" data-facet="${i}">${e(s.label)}${twin(s) ? ` (${ltr(s.range!)})` : ""} <small>${ltr(count.toLocaleString())}</small></button>`,
    )
    .join("")}</div>`;
}

const placeLine = (place: string[]) => place.map(e).join(" · ");

/** Above the books whose number starts with what was typed. */
export function numberHtml(n: NonNullable<SearchResult["number"]>, total: number): string {
  const maybe = n.maybe
    ? `<button type="button" class="link" data-query="${e(n.maybe)}">התכוונתם ל-${ltr(n.maybe)}?</button>`
    : "";
  if (n.full && !total) {
    const where =
      n.place.length > 1
        ? `המספר שייך ל: ${placeLine(n.place)}.`
        : `המספר ${ltr(n.code.slice(0, 3))} לא שייך לשום תת-מדור.`;
    return `<p class="empty">אין ספר במספר ${ltr(n.code)}.<br><span class="muted">${where}</span></p>`;
  }
  const place = n.place.length > 1 ? `<p class="num-place">${placeLine(n.place)}</p>` : "";
  return place || maybe ? `<div class="num-head">${place}${maybe}</div>` : "";
}

/** The books around a number. */
export const nearHtml = (n: NonNullable<SearchResult["number"]>): string =>
  n.near.length ? `<h2 class="near-head">המספרים הסמוכים</h2>${n.near.map(cardHtml).join("")}` : "";

/** Empty search: the library's sections, or what is inside the open one. */
export function sectionsHtml(sections: Section[], keys: string[]): string {
  const path = sectionPath(sections, keys);
  const open = path.at(-1);
  if (!open) return `<div class="sec-list">${sections.map((s, i) => sectionRow(s, i, false)).join("")}</div>`;
  // A divided sub-section can also be listed whole
  const whole = path.length > 1 && open.range ? [{ ...open, label: "כל הכותרים בתת-המדור", children: undefined }] : [];
  return `${crumbsHtml(path.map((s) => s.label))}<div class="sec-list">${[...whole, ...open.children!].map((s, i) => sectionRow(s, i, true)).join("")}</div>`;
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

  return `<div class="detail-bar">
      <button type="button" class="icon-btn" data-action="back" aria-label="חזרה לתוצאות" title="חזרה לתוצאות">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-5.5-5.5L19 12l-5.5 5.5" /></svg>
      </button>
      <button type="button" class="icon-btn" data-action="share" aria-label="שיתוף קישור לספר" title="שיתוף קישור לספר">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4m0 0L8 8m4-4 4 4M5 13v6h14v-6" /></svg>
      </button>
    </div>
    <div class="detail-scroll">
      <span class="code code-lg">מספר קטלוגי ${ltr(b.code)}</span>
      ${b.rare ? RARE_CHIP : ""}
      <h2 class="detail-title">${e(b.title)}</h2>
      ${b.author ? `<p class="detail-author">${e(b.author)}</p>` : ""}
      ${b.contributors ? `<p class="detail-alt">מחבר נוסף: ${e(b.contributors)}</p>` : ""}
      ${host}
      <section class="loc" id="loc"><h3>מיקום בספרייה</h3><div class="loc-body">${locLoadingHtml()}</div></section>
      <section class="loan" id="loan" hidden></section>
      ${factHtml ? `<dl class="facts">${factHtml}</dl>` : ""}
      ${b.notes ? `<p class="notes">${e(b.notes)}</p>` : ""}
      ${boundHtml(b.subs, "data-open")}
    </div>
    <section class="borrow" id="borrow" aria-label="השאלה"></section>`;
}

const referralHtml = (a: Also): string =>
  a.book
    ? `<button type="button" class="link" data-id="${e(a.book)}">${e(a.to)}</button>`
    : `<button type="button" class="link" data-query="${e(a.to)}">${e(a.to)}</button>`;

/** "תלמוד המערב ← תלמוד ירושלמי": why the results hold more than what was typed. */
export function alsoHtml(also: Also[], hints: Also[]): string {
  const followed = also.map(
    (a) => `<p class="also"><b>${e(a.word)}</b> <span aria-label="ראו גם">←</span> ${referralHtml(a)}</p>`,
  );
  const offered = hints.map(
    (a) =>
      `<p class="also"><button type="button" class="link" data-query="${e(a.word)}">${e(a.word)}</button> <span aria-label="ראו גם">←</span> ${e(a.to)}</p>`,
  );
  return [...followed, ...offered].join("");
}

const SHOW = `<span class="loc-go"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" /><circle cx="12" cy="10" r="2.3" /></svg>הצגה במפה</span>`;

/** For a book that was marked as one in English. */
export const englishHtml = () =>
  `<button type="button" class="loc-card" data-show-english aria-label="הצגה במפה: הספרים באנגלית, עמודות N1-N3">
    <span class="loc-text"><span class="loc-col">עמודות <b>${ltr("N1-N3")}</b></span><span class="muted">בין הספרים באנגלית. המדף המדויק לא ידוע.</span></span>
    ${SHOW}
  </button>`;

/** Under the location: whoever holds the book can say, or take back, that it is in English. */
export const englishSwitch = (on: boolean) =>
  `<button type="button" class="english" role="switch" aria-checked="${on}">
    <span>זה ספר באנגלית<small>ספרים באנגלית עומדים בעמודות ${ltr("N1-N3")}</small></span><i></i>
  </button>`;

/** Instead of shelves, for a book that is not on them. */
export const rareHtml = () => `<p class="loc-rare"><b>נמצא בארון הספרים הנדירים.</b> לקבלת גישה פנו לספרן.</p>`;

const locLoadingHtml = () => `<div class="loc-card skeleton"><span></span><span></span></div>`;

export function locHtml(
  hits: ShelfHit[],
  missingVols: number[],
  shelvesFor: (col: string) => number,
  place: string[],
): string {
  if (!hits.length) return `<p class="muted">המיקום של ספר זה עדיין לא מופה.</p>`;
  const [name, ...inner] = place;
  const section = name
    ? `<p class="loc-section">במדור <b>${e(name)}</b>${inner.map((x) => ` · ${e(x)}`).join("")}</p>`
    : "";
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
        ${SHOW}
      </button>`;
    })
    .join("");
  const missing = missingVols.length
    ? `<p class="muted">כרכים ${ltr(compressNumbers(missingVols))}: מיקום לא ידוע</p>`
    : "";
  return `${section}<div class="loc-cards">${cards}</div>${missing}`;
}
