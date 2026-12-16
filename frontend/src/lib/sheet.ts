import { animate } from "motion/mini";

import { SLIDE, SNAP } from "../theme/motion";
import { drag, flung, pull, type Drag } from "./drag";

/**
 * Motion for a bottom sheet: slides the panel in, drags it from its handle to the nearest snap
 * point (fractions of its height, 0 = fully open), or the next one a flick points to, dismisses it
 * past the last one, and slides it out from wherever it is once it has closed. A sheet on the right
 * slides in and out sideways and doesn't drag.
 */
export function createSheetMotion(
  snaps: () => number[],
  onDismiss: () => void,
  right: () => boolean,
) {
  let panel!: HTMLElement,
    backdrop!: HTMLElement,
    y = 0,
    slide: ReturnType<typeof animate> | undefined,
    fade: ReturnType<typeof animate> | undefined;
  const move = (target: number, transition: typeof SNAP | typeof SLIDE = SNAP) => {
    const from = y;
    y = target;
    slide = animate(
      panel,
      { transform: [`translateY(${from}px)`, `translateY(${target}px)`] },
      transition,
    );
  };
  const hidden = () => (right() ? "translate(100%, 0px)" : "translate(0px, 100%)");
  const open = () => {
    y = 0;
    fade = animate(backdrop, { opacity: [0, 1] }, { duration: 0.2 });
    slide = animate(panel, { transform: [hidden(), "translate(0px, 0px)"] }, SLIDE);
  };
  // The closed sheet's nodes slide out from wherever they were (`Leave` plays it); only one
  // closed mid-move measures where that is, so a close starts without a forced style pass.
  const exit = () => {
    const moving = (a: typeof slide) => a?.state === "running";
    const at = moving(slide) ? getComputedStyle(panel).transform : `translate(0px, ${y}px)`,
      faded = moving(fade) ? getComputedStyle(backdrop).opacity : "1";
    slide?.cancel();
    fade?.cancel();
    return [
      animate(backdrop, { opacity: [faded, "0"] }, { duration: 0.2 }).finished,
      animate(panel, { transform: [at, hidden()] }, SLIDE).finished,
    ];
  };
  let from = 0;
  const settle = (dy: number, vy: number) => {
    const points = snaps().map((s) => s * panel.offsetHeight);
    // A flick goes to the next snap point its way, or closes past the last; a drag settles on the nearest.
    if (flung(dy, vy, Infinity)) {
      const next = vy > 0 ? points.find((p) => p > y + 1) : points.findLast((p) => p < y - 1);
      return next === undefined ? (vy > 0 ? onDismiss() : move(points[0])) : move(next);
    }
    const h = panel.offsetHeight,
      lowest = points.at(-1)!;
    if (y > lowest + (h - lowest) / 2) return onDismiss();
    move(points.reduce((a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a)));
  };
  const grab = () => {
    // Caught mid-slide, the panel stays where it is under the finger.
    from = y = new DOMMatrix(getComputedStyle(panel).transform).m42;
    panel.getAnimations().forEach((a) => a.cancel());
    panel.style.transform = `translateY(${y}px)`;
  };
  const follow = {
    move: (d: Drag) => {
      y = Math.max(0, from + d.y);
      panel.style.transform = `translateY(${y}px)`;
    },
    end: (d: Drag) => settle(d.y, d.vy),
    cancel: () => settle(0, 0),
  };
  const handle = (el: HTMLElement) =>
    drag(el, {
      ...follow,
      start: (e) => {
        // The header's buttons aren't handles: WebKit sends a captured pointer's click to the handle, so Close never fired.
        if ((e.target as Element).closest("button")) return false;
        grab();
        return true;
      },
    });
  // A bottom sheet's body closes it too when pulled down from its top; any other touch scrolls the body.
  const body = (el: HTMLElement) => pull(el, { ...follow, start: grab });
  return {
    panel: (el: HTMLElement) => {
      panel = el;
    },
    backdrop: (el: HTMLElement) => {
      backdrop = el;
    },
    body,
    handle,
    open,
    exit,
  };
}
