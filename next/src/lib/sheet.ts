import { animate } from "motion/mini";

import { SLIDE, SNAP } from "../theme/motion";

/**
 * Motion for a bottom sheet: slides the panel in and out, and drags it from its handle to the
 * nearest snap point (fractions of its height, 0 = fully open) or dismisses it past the last one.
 */
export function createSheetMotion(snaps: () => number[], onDismiss: () => void) {
  let panel!: HTMLElement,
    backdrop!: HTMLElement,
    y = 0;
  const move = (target: number, transition: typeof SNAP | typeof SLIDE = SNAP) => {
    const from = y;
    y = target;
    return animate(
      panel,
      { transform: [`translateY(${from}px)`, `translateY(${target}px)`] },
      transition,
    );
  };
  const open = () => {
    y = 0;
    animate(backdrop, { opacity: [0, 1] }, { duration: 0.2 });
    return animate(panel, { transform: ["translateY(100%)", "translateY(0px)"] }, SLIDE);
  };
  const close = () => {
    animate(backdrop, { opacity: 0 }, { duration: 0.2 });
    return move(panel.offsetHeight, SLIDE);
  };
  const drag = (down: PointerEvent) => {
    // The header's buttons aren't handles: WebKit sends a captured pointer's click to the handle, so Close never fired.
    if ((down.target as Element).closest("button")) return;
    const handle = down.currentTarget as HTMLElement,
      h = panel.offsetHeight,
      start = down.clientY - y;
    let last = down.clientY,
      at = down.timeStamp,
      speed = 0;
    handle.setPointerCapture(down.pointerId);
    const onMove = (e: PointerEvent) => {
      y = Math.max(0, e.clientY - start);
      speed = (e.clientY - last) / Math.max(1, e.timeStamp - at);
      last = e.clientY;
      at = e.timeStamp;
      panel.style.transform = `translateY(${y}px)`;
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      const points = snaps().map((s) => s * h),
        lowest = points.at(-1)!;
      // A downward fling or a drag past halfway below the lowest snap point dismisses.
      if (speed > 0.8 || y > lowest + (h - lowest) / 2) return onDismiss();
      move(points.reduce((a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a)));
    };
    handle.addEventListener("pointermove", onMove, { passive: true });
    handle.addEventListener("pointerup", onUp, { once: true });
    handle.addEventListener("pointercancel", onUp, { once: true });
  };
  return {
    panel: (el: HTMLElement) => {
      panel = el;
    },
    backdrop: (el: HTMLElement) => {
      backdrop = el;
    },
    handle: (el: HTMLElement) => el.addEventListener("pointerdown", drag),
    open,
    close,
  };
}
