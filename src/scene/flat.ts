// The map on a library computer that cannot draw the 3D model: the flat plan of the mapping page, with the shelves of the open book lit.
// Nothing moves in it. It answers the same calls as the 3D scene, so the page does not have to know which one it has.

import { floorPlan } from "./plan";

interface Point {
  x: number;
  y: number;
}

export class FlatMap {
  readonly mode = "plan" as const;
  hasFocus = false;
  onColumnClick: (col: { id: string } | null, at: Point) => void = () => {};
  private readonly label = document.createElement("div");
  private lit: Element[] = [];

  constructor(
    private readonly host: HTMLElement,
    shelvesFor: (id: string) => number,
  ) {
    host.classList.add("is-flat");
    host.innerHTML = floorPlan(shelvesFor);
    this.label.className = "flat-label";
    this.label.hidden = true;
    host.append(this.label);
    host.addEventListener("click", (ev) => {
      const col = (ev.target as Element).closest("svg g[id]");
      this.onColumnClick(col && { id: col.id }, { x: ev.clientX, y: ev.clientY });
    });
    // The free part of the screen changes with the window and with the panel beside the plan
    new ResizeObserver(() => this.place()).observe(host.querySelector("svg")!);
  }

  focus(hits: { col: string }[], text: string) {
    this.clearFocus();
    this.lit = [...new Set(hits.map((h) => h.col.toLowerCase()))].flatMap(
      (id) => this.host.querySelector(`svg g[id="${CSS.escape(id)}"]`) ?? [],
    );
    if (!this.lit.length) return;
    for (const el of this.lit) el.classList.add("is-lit");
    this.hasFocus = true;
    this.label.textContent = text;
    this.label.hidden = false;
    this.place();
  }

  clearFocus() {
    for (const el of this.lit) el.classList.remove("is-lit");
    this.lit = [];
    this.hasFocus = false;
    this.label.hidden = true;
  }

  /** The label stands above the lit columns, or under them when there is no room, and inside the plan. */
  private place() {
    if (this.label.hidden) return;
    const boxes = this.lit.map((el) => el.getBoundingClientRect());
    const plan = this.host.querySelector("svg")!.getBoundingClientRect();
    const [left, right] = [Math.min(...boxes.map((b) => b.left)), Math.max(...boxes.map((b) => b.right))];
    const [top, bottom] = [Math.min(...boxes.map((b) => b.top)), Math.max(...boxes.map((b) => b.bottom))];
    const { offsetWidth: w, offsetHeight: h } = this.label;
    const x = Math.max(plan.left + 4, Math.min((left + right - w) / 2, plan.right - w - 4));
    const y = top - h - 8 < plan.top ? bottom + 8 : top - h - 8;
    this.label.style.left = `${x}px`;
    this.label.style.top = `${y}px`;
  }

  // What only the 3D map does
  show() {}
  zoom() {}
  setInsets() {}
  releaseKeys() {}
  key() {
    return false;
  }
}
