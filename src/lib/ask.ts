// Questions and waiting, in the site's own look: a centred window instead of the browser's, and a
// button that shows it is working.

import { escapeHtml as e } from "./text";

interface Question {
  /** what follows from it, under the question */
  body?: string;
  /** the button that does it, named after what it does */
  yes: string;
  danger?: boolean;
}

function open(question: string, { body = "", yes, danger = false }: Question, field = ""): Promise<HTMLDialogElement> {
  const dialog = document.createElement("dialog");
  dialog.className = "access ask";
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-labelledby", "askTitle");
  if (body) dialog.setAttribute("aria-describedby", "askBody");
  dialog.innerHTML = `<form method="dialog">
      <h2 id="askTitle">${e(question)}</h2>
      ${body ? `<p id="askBody" class="muted">${e(body)}</p>` : ""}
      ${field}
      <div class="ask-do">
        <button value="yes" class="btn ${danger ? "danger" : "primary"}">${e(yes)}</button>
        <button value="" class="btn"${danger && !field ? " autofocus" : ""}>חזרה</button>
      </div>
    </form>`;
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((resolve) =>
    dialog.addEventListener("close", () => {
      resolve(dialog);
      setTimeout(() => dialog.remove(), 300); // after it faded out
    }),
  );
}

/** True when it was accepted; closing the window or Escape is a no. */
export const ask = async (question: string, q: Question) => (await open(question, q)).returnValue === "yes";

/** A question with a line to write in, which may stay empty. Null when it was not accepted. */
export async function askText(question: string, q: Question & { label: string; max: number }): Promise<string | null> {
  const field = `<label>${e(q.label)}<textarea rows="2" maxlength="${q.max}"></textarea></label>`;
  const dialog = await open(question, q, field);
  return dialog.returnValue === "yes" ? dialog.querySelector("textarea")!.value.trim() : null;
}

export const askLeave = () => ask("לצאת בלי לשמור את השינויים?", { yes: "יציאה בלי לשמור", danger: true });

/** Runs the task once at a time, with the button marked as working (see .btn[aria-busy] in base.css). */
export async function working(button: Element | null | undefined, task: () => Promise<unknown>): Promise<void> {
  if (button?.ariaBusy === "true") return;
  button?.setAttribute("aria-busy", "true");
  try {
    await task();
  } finally {
    button?.removeAttribute("aria-busy");
  }
}

/** Grey rows in the shape of a list that is still on its way. */
export const waitingRows = (rows: number) =>
  `<li class="waiting skeleton" aria-hidden="true"><span></span><span></span></li>`.repeat(rows);

/** The same curve as --ease in base.css: starts gently and settles slowly. */
export const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Folds a row away and takes it out, so it does not come back while the list is asked for again. */
export async function foldAway(row: HTMLElement | null | undefined): Promise<void> {
  if (!row) return;
  if (calm()) return row.remove();
  row.style.overflow = "clip";
  row.style.minHeight = "0";
  const from = { height: `${row.offsetHeight}px`, opacity: 1 };
  const to = { height: "0", opacity: 0, paddingBlock: "0" };
  await row.animate([from, to], { duration: 280, easing: EASE }).finished.catch(() => {});
  row.remove();
}
