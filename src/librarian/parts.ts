// The librarian's page is a home screen with large buttons and one part at a time behind them. The
// part is in the address (#loans), so the browser's back button returns to the home screen.

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const parts = [...document.querySelectorAll<HTMLElement>("[data-part]")];
const TITLE = document.title;

/** The open part, or "" at home. */
export const currentPart = () => {
  const name = location.hash.slice(1);
  return parts.some((p) => p.dataset.part === name) ? name : "";
};

function showPart() {
  const now = currentPart();
  for (const p of parts) p.hidden = p.dataset.part !== now;
  $("home").hidden = !!now;
  const name = now && document.querySelector(`#home [href="#${now}"] b`)!.textContent!;
  $("pageTitle").textContent = name || "ספרן";
  document.title = name ? `${name} · ${TITLE}` : TITLE;
  const back = $<HTMLAnchorElement>("back");
  back.href = now ? "#" : "./";
  back.setAttribute("aria-label", now ? "חזרה למסך הספרן" : "חזרה לקטלוג");
  scrollTo(0, 0);
}

/** `opened` runs when the librarian moves to a part, or back home. */
export function initParts(opened: (part: string) => void) {
  addEventListener("hashchange", () => {
    showPart();
    opened(currentPart());
  });
  showPart();
}

/** The line under a button on the home screen. */
export function setStatus(part: string, text: string, strong = false) {
  const el = document.querySelector<HTMLElement>(`#home [href="#${part}"] small`)!;
  el.textContent = text;
  el.classList.toggle("warn", strong);
}

const STEP = 20;
/**
 * Keeps a long list short: the first rows, and a button for more. Call it again after the list was
 * filled; what the librarian already opened stays open.
 */
export function showFirst(list: HTMLElement, first: number) {
  const rows = [...list.children] as HTMLElement[];
  const shown = Math.max(first, Number(list.dataset.shown ?? 0));
  rows.forEach((row, i) => (row.hidden = i >= shown));
  let button = list.nextElementSibling as HTMLButtonElement | null;
  if (!button?.matches(".show-more")) {
    button = document.createElement("button");
    button.type = "button";
    button.className = "show-more";
    button.addEventListener("click", () => {
      const all = list.children.length;
      const now = Number(list.dataset.shown ?? first);
      list.dataset.shown = String(now >= all ? first : now + STEP);
      showFirst(list, first);
      if (now >= all) list.scrollIntoView({ block: "nearest" });
    });
    list.after(button);
  }
  button.hidden = rows.length <= first;
  button.textContent = shown >= rows.length ? "הצג פחות" : `הצג עוד (${(rows.length - shown).toLocaleString("he")})`;
}
