import { drag, flung, PRESS_SLOP } from "../../lib/gestures/drag";

/** How far (px) two fingers spread before the picture opens to zoom. */
const PINCH = 40;

/** Two fingers spreading on a deck's card zoom it. */
export function pinch(el: HTMLElement, zoom: () => void) {
  const fingers = new Map<number, { x: number; y: number }>();
  let span = 0;
  const gap = () => {
    const [a, b] = [...fingers.values()];
    return Math.hypot(a!.x - b!.x, a!.y - b!.y);
  };
  const at = (e: PointerEvent) => fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  el.addEventListener("pointerdown", (e) => {
    // A finger lifted off the card is never heard, so a new touch starts afresh.
    if (e.isPrimary) fingers.clear();
    at(e);
    if (fingers.size === 2) span = gap();
  });
  el.addEventListener("pointermove", (e) => {
    if (!fingers.has(e.pointerId)) return;
    at(e);
    if (fingers.size !== 2 || gap() - span < PINCH) return;
    fingers.clear();
    zoom();
  });
  for (const end of ["pointerup", "pointercancel"] as const)
    el.addEventListener(end, (e) => fingers.delete(e.pointerId));
}

/**
 * Swiping a finger or pen up on a deck's bar pulls Details up. Nothing else is taken, as the click
 * that ends a drag is swallowed: a mouse, or a thumb that drifts on a button, still presses it.
 */
export function pullDetails(el: HTMLElement, h: { start: () => boolean; open: () => void }) {
  const settle = () => {
    el.style.transition = el.style.translate = "";
  };
  drag(el, {
    start: (e) => e.pointerType !== "mouse" && h.start(),
    axis: "y",
    slop: (target) => (target.closest("button") ? PRESS_SLOP : undefined),
    take: (d) => d.y < 0,
    // The bar follows an upward pull a little, then settles back as it lets go.
    move: (d) => {
      el.style.transition = "none";
      el.style.translate = d.y < 0 ? `0 ${d.y / 4}px` : "";
    },
    end: (d) => {
      settle();
      if (d.y < 0 && flung(d.y, d.vy, 40)) h.open();
    },
    cancel: settle,
  });
}
