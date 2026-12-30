import { drag, flung, pullDown, type Drag } from "../../lib/gestures/drag";
import { animate, reducedMotion, SLIDE_IN, SLIDE_OUT, SNAP } from "../../lib/screen/motion";

const FRAME_MS = 16;

/**
 * Motion for a bottom sheet: slides the panel in, drags it from its header or from its body when
 * scrolled to the top, dismisses it on a downward flick or past half its height, else settles it
 * back open, and slides it out from wherever it is once it has closed.
 */
export function createSheetMotion(onDismiss: () => void) {
  let panel!: HTMLElement,
    backdrop!: HTMLElement,
    y = 0,
    slide: Animation | undefined,
    fade: Animation | undefined,
    leaving: Animation[] = [],
    heldFrame = 0,
    heldTimer = 0;
  const release = () => {
    cancelAnimationFrame(heldFrame);
    clearTimeout(heldTimer);
    heldFrame = heldTimer = 0;
  };
  // Holds new animations `at` a time until that frame draws: WebKit can draw it hundreds of ms
  // late (a session's first sheet), by when a running slide would have ended unseen. A frame held
  // up partway keeps the time it began at, so the slide starts after it.
  const hold = (animations: Animation[], at: number) => {
    release();
    for (const a of animations) {
      a.currentTime = at;
      a.pause();
    }
    heldFrame = requestAnimationFrame((began) => {
      heldFrame = 0;
      const play = () => animations.forEach((a) => a.play());
      if (performance.now() - began > FRAME_MS) heldTimer = window.setTimeout(play);
      else play();
    });
  };
  const cancelExit = () => {
    release();
    for (const a of leaving) a.cancel();
    leaving = [];
  };
  const move = (target: number) => {
    const from = y;
    y = target;
    if (reducedMotion.matches) {
      panel.style.transform = `translateY(${target}px)`;
      backdrop.style.opacity = "";
      return;
    }
    const opacity = backdrop.style.opacity;
    backdrop.style.opacity = "";
    if (opacity) fade = animate(backdrop, { opacity: [opacity, "1"] }, SNAP);
    slide = animate(
      panel,
      { transform: [`translateY(${from}px)`, `translateY(${target}px)`] },
      SNAP,
    );
  };
  const open = () => {
    cancelExit();
    y = 0;
    if (panel) panel.style.transform = "";
    if (backdrop) backdrop.style.opacity = "";
    fade = animate(backdrop, { opacity: [0, 1] }, SLIDE_IN);
    slide = animate(panel, { transform: ["translateY(100%)", "translateY(0px)"] }, SLIDE_IN);
    hold([fade, slide], 0);
  };
  // The closed sheet's nodes slide out from wherever they were (`Leave` plays it); only one
  // closed mid-move measures where that is, so a close starts without a forced style pass.
  const exit = () => {
    cancelExit();
    const moving = (a: typeof slide) => a?.playState === "running" || a?.playState === "paused";
    const at = moving(slide) ? getComputedStyle(panel).transform : `translateY(${y}px)`,
      faded = moving(fade) ? getComputedStyle(backdrop).opacity : backdrop.style.opacity || "1";
    slide?.cancel();
    fade?.cancel();
    leaving = [
      animate(backdrop, { opacity: [faded, "0"] }, SLIDE_OUT),
      animate(panel, { transform: [at, "translateY(100%)"] }, SLIDE_OUT),
    ];
    // A frame in already: a new animation's first frame draws its start, so the close would show
    // one frame late.
    hold(leaving, FRAME_MS);
    return leaving.map((a) => a.finished);
  };
  let from = 0,
    height = 1;
  const settle = (dy: number, vy: number) =>
    (flung(dy, vy, Infinity) ? vy > 0 : y > height / 2) ? onDismiss() : move(0);
  const grab = () => {
    // Caught mid-slide, the panel stays where it is under the finger; measure once before writing transforms.
    height = panel.offsetHeight || 1;
    from = y = new DOMMatrix(getComputedStyle(panel).transform).m42;
    release();
    panel.getAnimations().forEach((a) => a.cancel());
    panel.style.transform = `translateY(${y}px)`;
  };
  let dragged = false;
  const follow = {
    move: (d: Drag) => {
      dragged = true;
      y = Math.max(0, from + d.y);
      panel.style.transform = `translateY(${y}px)`;
      backdrop.style.opacity = String(Math.max(0, 1 - y / height));
    },
    end: (d: Drag) => settle(d.y, d.vy),
    cancel: () => settle(0, 0),
  };
  const body = (el: HTMLElement) => pullDown(el, { ...follow, start: grab });
  const handle = (el: HTMLElement) =>
    drag(el, {
      ...follow,
      start: (e) => {
        // The header's buttons aren't handles: WebKit would send a captured pointer's click to the handle, not Close.
        if ((e.target as Element).closest("button")) return false;
        grab();
        // A press lifted before it drags settles the caught panel back open.
        dragged = false;
        const lift = new AbortController();
        const release = (u: PointerEvent) => {
          if (u.pointerId !== e.pointerId) return;
          lift.abort();
          if (!dragged && y) move(0);
        };
        window.addEventListener("pointerup", release, { signal: lift.signal });
        window.addEventListener("pointercancel", release, { signal: lift.signal });
        return true;
      },
    });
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
