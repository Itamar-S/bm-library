// The search panel: a floating side panel on wide screens, a draggable bottom sheet on phones.
// Reports how much of the canvas it covers so the 3D view can centre in the rest.

type Snap = "peek" | "half" | "full";

export function sheetHeight(snap: Snap, height: number, viewport: number) {
  const half = Math.min(height, Math.round(viewport * 0.48));
  if (snap === "full") return height;
  return snap === "half" ? half : Math.min(184, Math.round(half * 0.65));
}

export function initSheet(panel: HTMLElement, grabber: HTMLElement, onInsets: (right: number, bottom: number) => void) {
  const search = panel.querySelector<HTMLInputElement>('input[type="search"]')!;
  const phone = matchMedia("(max-width: 760px)");
  let snap: Snap = "half";

  const visible = (s: Snap) => sheetHeight(s, panel.offsetHeight, innerHeight);

  function reportInsets() {
    // Under a full sheet the 3D view stays as it was: moving it unseen only slows the slide down
    if (phone.matches) onInsets(0, visible(snap === "full" ? "half" : snap));
    else onInsets(innerWidth - panel.offsetLeft + 8, 0);
  }

  function setSnap(s: Snap, animate = true) {
    drag = null;
    if (phone.matches && s !== "full") search.blur();
    snap = s;
    panel.dataset.sheet = s;
    panel.style.transition = animate ? "" : "none";
    panel.style.setProperty("--sheet-y", phone.matches ? `${panel.offsetHeight - visible(s)}px` : "0px");
    reportInsets();
  }

  // Drag the handle (or the header) on phones; snap to the nearest height, flicks win.
  let drag: { id: number; y: number; start: number; t: number } | null = null;
  const dragZone = [grabber, panel.querySelector<HTMLElement>(".panel-head")!];
  for (const el of dragZone) {
    el.addEventListener("pointerdown", (e) => {
      if (drag || !phone.matches || (e.target as HTMLElement).closest("a,button,input")) return;
      const current = panel.offsetHeight - visible(snap);
      drag = { id: e.pointerId, y: e.clientY, start: current, t: performance.now() };
      el.setPointerCapture(e.pointerId);
      panel.style.transition = "none";
    });
    el.addEventListener("pointermove", (e) => {
      if (drag?.id !== e.pointerId) return;
      const y = Math.min(panel.offsetHeight - visible("peek"), Math.max(0, drag.start + e.clientY - drag.y));
      panel.style.setProperty("--sheet-y", `${y}px`);
    });
    el.addEventListener("lostpointercapture", (e) => {
      if (drag?.id === e.pointerId) setSnap(snap);
    });
    el.addEventListener("pointerup", (e) => {
      if (drag?.id !== e.pointerId) return;
      const dy = e.clientY - drag.y;
      const v = dy / Math.max(1, performance.now() - drag.t);
      const y = drag.start + dy;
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

  // A software keyboard can shrink just the visual viewport. Leave pinch zoom alone.
  const viewport = window.visualViewport;
  if (viewport) {
    const fitKeyboard = () => {
      const covered = viewport.scale === 1 ? Math.max(0, innerHeight - viewport.height - viewport.offsetTop) : 0;
      panel.toggleAttribute("data-compact", covered > 0 && viewport.height < 400);
      panel.style.setProperty("--keyboard", `${covered}px`);
    };
    viewport.addEventListener("resize", fitKeyboard);
    viewport.addEventListener("scroll", fitKeyboard);
  }
  search.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && matchMedia("(pointer: coarse)").matches) search.blur();
  });

  phone.addEventListener("change", () => setSnap(snap, false));
  new ResizeObserver(() => setSnap(snap, false)).observe(panel);
  setSnap("half", false);

  return {
    expand: () => setSnap("full"),
    half: () => setSnap("half"),
    reportInsets,
  };
}
