// The search panel: a floating side panel on wide screens, a draggable bottom sheet on phones.
// Reports how much of the canvas it covers so the 3D view can centre in the rest.

type Snap = "peek" | "half" | "full";

export function initSheet(panel: HTMLElement, grabber: HTMLElement, onInsets: (right: number, bottom: number) => void) {
  const phone = matchMedia("(max-width: 760px)");
  let snap: Snap = "half";

  const visible = (s: Snap) => {
    const H = panel.offsetHeight;
    return s === "full" ? H : s === "half" ? Math.min(H, Math.round(innerHeight * 0.48)) : 184;
  };

  function reportInsets() {
    if (phone.matches) onInsets(0, snap === "full" ? 0 : visible(snap));
    else onInsets(innerWidth - panel.offsetLeft + 8, 0);
  }

  function setSnap(s: Snap, animate = true) {
    snap = s;
    panel.dataset.sheet = s;
    panel.style.transition = animate ? "" : "none";
    panel.style.setProperty("--sheet-y", phone.matches ? `${panel.offsetHeight - visible(s)}px` : "0px");
    reportInsets();
  }

  // Drag the handle (or the header) on phones; snap to the nearest height, flicks win.
  let drag: { y: number; start: number; t: number } | null = null;
  const dragZone = [grabber, panel.querySelector<HTMLElement>(".panel-head")!];
  for (const el of dragZone) {
    el.addEventListener("pointerdown", (e) => {
      if (!phone.matches || (e.target as HTMLElement).closest("a,button,input")) return;
      const current = panel.offsetHeight - visible(snap);
      drag = { y: e.clientY, start: current, t: performance.now() };
      el.setPointerCapture(e.pointerId);
      panel.style.transition = "none";
    });
    el.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const y = Math.max(0, drag.start + e.clientY - drag.y);
      panel.style.setProperty("--sheet-y", `${y}px`);
    });
    el.addEventListener("pointerup", (e) => {
      if (!drag) return;
      const dy = e.clientY - drag.y;
      const v = dy / Math.max(1, performance.now() - drag.t);
      const y = drag.start + dy;
      drag = null;
      const order: Snap[] = ["full", "half", "peek"];
      let next: Snap;
      if (Math.abs(v) > 0.6) next = order[Math.min(2, Math.max(0, order.indexOf(snap) + (v > 0 ? 1 : -1)))]!;
      else {
        next = order.reduce((best, s) =>
          Math.abs(panel.offsetHeight - visible(s) - y) < Math.abs(panel.offsetHeight - visible(best) - y) ? s : best,
        );
      }
      if (Math.abs(dy) < 4) next = snap === "peek" ? "half" : snap; // a tap opens a peeking sheet
      setSnap(next);
    });
  }

  phone.addEventListener("change", () => setSnap(snap, false));
  new ResizeObserver(() => setSnap(snap, false)).observe(panel);
  setSnap("half", false);

  return {
    expand: () => phone.matches && setSnap("full"),
    half: () => phone.matches && setSnap("half"),
    reportInsets,
  };
}
