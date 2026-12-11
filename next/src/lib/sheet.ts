import { animate } from "motion/mini";

import { SLIDE, SNAP } from "../theme/motion";

/**
 * Motion for a bottom sheet: slides the panel in and out, and drags it from its handle to the
 * nearest snap point (fractions of its height, 0 = fully open) or dismisses it past the last one.
 */
export function createSheetMotion(snaps: () => number[], onDismiss: () => void) {
  let panel!: HTMLElement,
    backdrop!: HTMLElement,
    handle!: HTMLElement,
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
  /** Tracks a drag from `from`: `to` follows each move and `finish` snaps or dismisses on lift. */
  const follow = (from: number, time: number) => {
    const h = panel.offsetHeight,
      start = from - y;
    let last = from,
      at = time,
      speed = 0;
    const to = (clientY: number, time: number) => {
      y = Math.max(0, clientY - start);
      speed = (clientY - last) / Math.max(1, time - at);
      last = clientY;
      at = time;
      panel.style.transform = `translateY(${y}px)`;
    };
    const finish = () => {
      const points = snaps().map((s) => s * h),
        lowest = points.at(-1)!;
      // A downward fling or a drag past halfway below the lowest snap point dismisses.
      if (speed > 0.8 || y > lowest + (h - lowest) / 2) return onDismiss();
      move(points.reduce((a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a)));
    };
    return { to, finish };
  };
  // The handle and header drag with any pointer.
  const drag = (down: PointerEvent) => {
    // The header's buttons aren't handles: WebKit sends a captured pointer's click to the handle, so Close never fired.
    if ((down.target as Element).closest("button")) return;
    const handle = down.currentTarget as HTMLElement;
    handle.setPointerCapture(down.pointerId);
    const { to, finish } = follow(down.clientY, down.timeStamp);
    const onMove = (e: PointerEvent) => to(e.clientY, e.timeStamp);
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      finish();
    };
    handle.addEventListener("pointermove", onMove, { passive: true });
    handle.addEventListener("pointerup", onUp, { once: true });
    handle.addEventListener("pointercancel", onUp, { once: true });
  };
  // The body drags down by touch once it is scrolled to its top.
  const touch = (handle: () => HTMLElement) => (el: HTMLElement) => {
    el.addEventListener("touchstart", (down) => {
      const target = down.target as Element,
        t = down.touches[0];
      if (down.touches.length > 1 || handle().contains(target) || target.closest("[role=slider]"))
        return;
      for (let e: Element | null = target; e && e !== el; e = e.parentElement)
        if (e.scrollTop > 0) return;
      let drag: ReturnType<typeof follow> | undefined;
      const onMove = (e: TouchEvent) => {
        const dy = e.touches[0].clientY - t.clientY;
        if (!drag) {
          if (Math.abs(e.touches[0].clientX - t.clientX) > Math.abs(dy) || dy < 0) return end();
          if (dy < 8) return;
          drag = follow(e.touches[0].clientY, e.timeStamp);
        }
        e.preventDefault();
        drag.to(e.touches[0].clientY, e.timeStamp);
      };
      const end = () => {
        el.removeEventListener("touchmove", onMove);
        el.removeEventListener("touchend", end);
        el.removeEventListener("touchcancel", end);
        drag?.finish();
      };
      el.addEventListener("touchmove", onMove, { passive: false });
      el.addEventListener("touchend", end);
      el.addEventListener("touchcancel", end);
    });
  };
  return {
    panel: (el: HTMLElement) => {
      panel = el;
    },
    backdrop: (el: HTMLElement) => {
      backdrop = el;
    },
    handle: (el: HTMLElement) => {
      handle = el;
      el.addEventListener("pointerdown", drag);
    },
    body: touch(() => handle),
    open,
    close,
  };
}
