// The two buttons on the main screen, for whoever chose a name: their books and their messages.

import { token } from "../lib/access";
import { isLate } from "../lib/loans";
import { rpc } from "../lib/rest";
import { currentVisitor, openMyLoans, openMyMessages, prepareMine, showCounts } from "./sign-in";

interface Status {
  error?: string;
  /** one for each book that is out */
  dues: (string | null)[];
  unread: number;
}

const badge = (n: number, kind = "") => (n ? ` <i class="badge ${kind}">${n}</i>` : "");

async function show(box: HTMLElement) {
  const who = currentVisitor();
  box.hidden = !who;
  if (!who) return showCounts({ out: 0, late: 0, unread: 0 });
  const draw = (s: Status | null) => {
    const late = s?.dues.filter((d) => isLate(d)).length ?? 0;
    const unread = s?.unread ?? 0;
    showCounts({ out: s?.dues.length ?? 0, late, unread });
    box.innerHTML = `<button type="button" data-mine="loans"${late ? ` class="is-late"` : ""}>הספרים שלי${
      late ? ` <i class="badge late">${late} באיחור</i>` : badge(s?.dues.length ?? 0)
    }</button>
      <button type="button" data-mine="messages"${unread ? ` class="is-new"` : ""}>${unread ? "הודעות חדשות" : "הודעות"}${badge(unread, "new")}</button>`;
  };
  if (!box.childElementCount || box.dataset.person !== String(who.id)) draw(null);
  box.dataset.person = String(who.id);
  // Without an answer the buttons still work: they ask for the code, or say that there is no connection
  const res = await rpc<Status>("my_status", { p_token: token(), p_person: who.id }).catch(() => null);
  if (!res || res.error || currentVisitor()?.id !== who.id) return;
  draw(res);
  prepareMine();
}

export function initMine(box: HTMLElement) {
  const refresh = () => void show(box);
  box.addEventListener("click", (ev) => {
    const which = (ev.target as HTMLElement).closest<HTMLElement>("[data-mine]")?.dataset.mine;
    if (which === "loans") openMyLoans();
    if (which === "messages") openMyMessages();
  });
  // "person": another name; "mine": something was borrowed, returned or read
  for (const type of ["person", "mine"]) addEventListener(type, refresh);
  document.addEventListener("visibilitychange", () => !document.hidden && refresh());
  refresh();
}
