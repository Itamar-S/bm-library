// The search panel: a floating side panel on wide screens, a draggable bottom sheet on phones.
// Reports how much of the canvas it covers so the 3D view can centre in the rest.

import { calm, EASE } from "../lib/ask";

type Snap = "peek" | "half" | "full";

export function sheetHeight(snap: Snap, height: number, viewport: number) {
  const half = Math.min(height, Math.round(viewport * 0.48));
  if (snap === "full") return height;
  return snap === "half" ? half : Math.min(192, Math.round(half * 0.65));
}

export function initSheet(panel: HTMLElement, grabber: HTMLElement, onInsets: (right: number, bottom: number) => void) {
  const search = panel.querySelector<HTMLInputElement>('input[type="search"]')!;
  const phone = matchMedia("(max-width: 760px)");
  let snap: Snap = "half";

  // A snap often follows a new list or detail page. Use the last measured size without laying it out again.
  let height = panel.offsetHeight;
  let viewportHeight = innerHeight;
  const visible = (s: Snap) => sheetHeight(s, height, viewportHeight);

  function reportInsets() {
    // Under a full sheet the 3D view stays as it was: moving it unseen only slows the slide down
    if (phone.matches) onInsets(0, visible(snap === "full" ? "half" : snap));
    else onInsets(innerWidth - panel.offsetLeft + 8, 0);
  }

  // How far down the sheet stands, and what is moving it there
  let at = 0;
  let motion: Animation | undefined;
  const bar = () => panel.querySelector<HTMLElement>(".borrow");

  /** `--room` is what the pages in the sheet leave free at their bottom: the part of the sheet below the screen. */
  function setSnap(s: Snap, animate = true) {
    const from = motion ? new DOMMatrix(getComputedStyle(panel).transform).m42 : at;
    motion?.cancel();
    motion = undefined;
    drag = null;
    if (phone.matches && s !== "full") search.blur();
    snap = s;
    panel.dataset.sheet = s;
    panel.style.transition = animate ? "" : "none";
    at = phone.matches ? height - visible(s) : 0;
    panel.style.setProperty("--sheet-y", `${at}px`);
    const moves = animate && phone.matches && from !== at && !calm();
    // On the way the pages are as tall as they will be or were, and the bar for borrowing stays where it is on
    // the screen: it moves against the sheet
    const room = moves ? Math.min(from, at) : at;
    panel.style.setProperty("--room", `${room}px`);
    const still = bar();
    if (still) still.style.translate = "";
    if (moves) {
      motion = (still ?? panel).animate(still && { translate: [`0 ${room - from}px`, `0 ${room - at}px`] }, {
        duration: 450,
        easing: EASE,
        fill: "forwards",
      });
      motion.onfinish = () => {
        panel.style.setProperty("--room", `${at}px`);
        motion?.cancel();
        motion = undefined;
      };
    }
    reportInsets();
  }

  // Drag the handle (or the header) on phones; snap to the nearest height, flicks win.
  let drag: { id: number; y: number; start: number; t: number } | null = null;
  const dragZone = [grabber, panel.querySelector<HTMLElement>(".panel-head")!];
  for (const el of dragZone) {
    el.addEventListener("pointerdown", (e) => {
      if (drag || !phone.matches || (e.target as HTMLElement).closest("a,button,input")) return;
      if (motion) setSnap(snap, false);
      const current = at;
      drag = { id: e.pointerId, y: e.clientY, start: current, t: performance.now() };
      el.setPointerCapture(e.pointerId);
      panel.style.transition = "none";
    });
    el.addEventListener("pointermove", (e) => {
      if (drag?.id !== e.pointerId) return;
      const y = Math.min(height - visible("peek"), Math.max(0, drag.start + e.clientY - drag.y));
      at = y;
      panel.style.setProperty("--sheet-y", `${y}px`);
      panel.style.setProperty("--room", "0px");
      const still = bar();
      if (still) still.style.translate = `0 ${-y}px`;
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
          Math.abs(height - visible(s) - y) < Math.abs(height - visible(best) - y) ? s : best,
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
  new ResizeObserver(() => {
    height = panel.offsetHeight;
    viewportHeight = innerHeight;
    setSnap(snap, false);
  }).observe(panel, { box: "border-box" });
  setSnap("half", false);

  return {
    expand: () => setSnap("full"),
    half: () => setSnap("half"),
    /** Pulls a low sheet up until this many pixels of it show. */
    makeRoom: (pixels: number) => {
      if (phone.matches && visible(snap) < pixels) setSnap(visible("half") < pixels ? "full" : "half");
    },
    reportInsets,
  };
}
