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

let open = "";
let target: HTMLElement | null = null;

/** Opens a part with the cursor in one of its fields. */
export function goTo(part: string, field: HTMLElement) {
  target = field;
  location.hash = part;
}

const tile = (part: string) => document.querySelector<HTMLElement>(`#home [href="#${part}"]`);
const card = (part: string) => parts.find((p) => p.dataset.part === part);

/** The button on the home screen grows into its part, and the part folds back into its button. */
function flowTo(now: string) {
  const was = open;
  const [from, to] = [was ? card(was) : tile(now), now ? card(now) : tile(was)];
  open = now;
  // What had the focus is hidden now: it moves on to the title, or back to the button that opened the part
  const show = () => {
    showPart(now);
    (now ? (target ?? $("pageTitle")) : tile(was))?.focus({ preventScroll: true });
    target = null;
  };
  if (!document.startViewTransition || !from || !to || matchMedia("(prefers-reduced-motion: reduce)").matches)
    return show();
  from.style.viewTransitionName = "part";
  const flow = document.startViewTransition(() => {
    from.style.viewTransitionName = "";
    show();
    to.style.viewTransitionName = "part";
  });
  const done = () => (to.style.viewTransitionName = "");
  flow.finished.then(done, done);
  flow.ready.catch(() => {}); // another press came first: it goes straight there
}

function showPart(now: string) {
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
    flowTo(currentPart());
    opened(currentPart());
  });
  open = currentPart();
  showPart(open);
}

/** The line under a button on the home screen. */
export function setStatus(part: string, text: string) {
  tile(part)!.querySelector("small")!.textContent = text;
}

/** The number on a button: how many things there wait for the librarian. */
export function setBadge(part: string, count: number, kind: "late" | "new") {
  const button = tile(part)!;
  let badge = button.querySelector(".badge");
  if (!count) return badge?.remove();
  if (!badge) {
    badge = document.createElement("i");
    badge.className = `badge ${kind}`;
    button.append(badge);
  }
  badge.textContent = count.toLocaleString("he");
}

/** Fills a list; the first time, in place of the grey rows, it fades in. */
export function fill(list: HTMLElement, html: string) {
  const first = !!list.querySelector(".waiting");
  list.innerHTML = html;
  if (first && !matchMedia("(prefers-reduced-motion: reduce)").matches)
    list.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, easing: "ease-out" });
}

const STEP = 20;
/**
 * Keeps a long list short: the first rows, and a button for more. Call it again after the list was
 * filled; what the librarian already opened stays open.
 */
export function showFirst(list: HTMLElement, first: number) {
  const rows = [...list.children].filter((row) => !row.matches(".muted")) as HTMLElement[]; // without a closing note
  const shown = Math.max(first, Number(list.dataset.shown ?? 0));
  rows.forEach((row, i) => (row.hidden = i >= shown));
  for (const note of list.querySelectorAll<HTMLElement>(":scope > .muted")) note.hidden = shown < rows.length;
  let button = list.nextElementSibling as HTMLButtonElement | null;
  if (!button?.matches(".show-more")) {
    button = document.createElement("button");
    button.type = "button";
    button.className = "show-more";
    button.addEventListener("click", () => {
      const all = list.querySelectorAll(":scope > :not(.muted)").length;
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
