import { pan } from "../../lib/drag";
import {
  band,
  bandSpeed,
  landing,
  paced,
  rested,
  RETURN,
  springAt,
  TURN,
  type Spring,
} from "../../lib/strip";
import { motionScale, reducedMotion } from "../../theme/motion";

/** The screen's edges, where iOS's own swipe goes back and forward. */
export const EDGE = 24;
/** How much wider the tab indicator grows as a page is pulled past an end by its own width. */
const STRETCH = 0.4;
/** Subtle directional settle (px) for the newly shown tab after a committed swipe. */
const SETTLE_IN = 28;
/** Firmer rubber-band width at the first and last tabs than when pulling toward an adjacent tab. */
const EDGE_GIVE = 0.32;
/** `Node.DOCUMENT_POSITION_FOLLOWING`, used without assuming a global `Node` in unit tests. */
const FOLLOWING = 4;

/** What takes a sideways touch itself. */
const CONTROLS = "input, textarea, select, canvas, audio, video[controls], [contenteditable]";
/** Elements that own horizontal swipes themselves (cards, swipe decks, sliders). */
const NO_SWIPE = "[data-no-page-swipe], [data-swipe-deck], [data-no-swipe]";
/** What lies over the page while open. */
const OVERLAYS = ".pswp, .popover:not([data-closed]), [role=dialog]:not([inert], [inert] *)";

export type SwipePages<T extends string = string> = {
  value: T;
  options: readonly { value: T }[];
  onChange: (value: T) => void;
};

const elementOf = (t: EventTarget | null): Element | null => {
  if (!t || typeof t !== "object") return null;
  if ("closest" in t && typeof t.closest === "function") return t as Element;
  return "parentElement" in t
    ? ((t as { parentElement: Element | null }).parentElement ?? null)
    : null;
};

/** Whether an active viewer, popover or dialog currently lies over `root`. */
function hasOverlayOver(root: HTMLElement) {
  for (const el of document.querySelectorAll(OVERLAYS)) {
    if (el.contains(root)) continue;
    // An earlier full-screen layer (e.g. Settings) sits beneath Browse in DOM order.
    if (
      el.hasAttribute("data-screen") &&
      root.isConnected &&
      el.isConnected &&
      !(root.compareDocumentPosition(el) & FOLLOWING)
    )
      continue;
    return true;
  }
  return false;
}

/** Fast touchstart check with zero style/layout reads. */
const freeQuick = (target: Element, root: HTMLElement) =>
  !target.closest(CONTROLS) && !target.closest(NO_SWIPE) && !hasOverlayOver(root);

/** Checks ancestor touch-action and horizontal scrollers once a horizontal drag actually commits. */
function freeScroll(target: Element, root: HTMLElement) {
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) {
    if (el.hasAttribute("data-page-swipe")) return true;
    const { overflowX, touchAction } = getComputedStyle(el);
    if (touchAction === "none" || touchAction === "pan-x") return false;
    if (/auto|scroll/.test(overflowX) && el.scrollWidth > el.clientWidth + 1) return false;
  }
  return true;
}

/** Adjacent tab step (`-1`, `0`, or `1`) for a swipe of `dx` px at velocity `v` px/s across `width` px. */
export function adjacentStep(
  index: number,
  count: number,
  dx: number,
  v: number,
  width: number,
): -1 | 0 | 1 {
  if (count < 2 || index < 0 || index >= count || width <= 0) return 0;
  const min = index > 0 ? -1 : 0;
  const max = index < count - 1 ? 1 : 0;
  const step = landing(-dx / width, 0, dx, v);
  return Math.min(max, Math.max(min, step)) as -1 | 0 | 1;
}

/** Smooth horizontal displacement of `pane`, rubber-banding more firmly at the first and last tabs. */
export function dragOffset(dx: number, width: number, canMove: boolean) {
  return band(dx, canMove ? width : width * EDGE_GIVE);
}

/**
 * Horizontal touch swipe between a browser frame's pages (Civitai's Models/Images/Videos, Reddit's
 * All/Media/Posts/Images/Videos). Follows the finger with rubber-banding at the ends, moves the top
 * bar's tab indicator in sync, and switches to the adjacent option on commit.
 */
export function browseSwipe(
  pane: HTMLElement,
  getPages: () => SwipePages | undefined,
  opts?: {
    indicator?: () => HTMLElement | undefined;
    disabled?: () => boolean;
  },
) {
  let index = 0,
    count = 0,
    width = 1,
    currentDx = 0,
    visualX = 0,
    dragging = false,
    frame = 0,
    mode: "idle" | "return" | "settle" = "idle";

  const halt = () => {
    if (!frame) return;
    cancelAnimationFrame(frame);
    frame = 0;
    mode = "idle";
  };

  const shift = (x: number) => {
    visualX = x;
    pane.style.transform = `translate3d(${Math.round(x * 100) / 100}px, 0, 0)`;
  };

  const point = (dx: number) => {
    const bar = opts?.indicator?.();
    if (!bar || count < 2) return;
    const atEdge = (dx > 0 && index === 0) || (dx < 0 && index === count - 1);
    const ratio = atEdge ? band(dx, width) / width : Math.max(-1, Math.min(1, dx / width));
    const at = index - ratio;
    const stop = Math.min(count - 1, Math.max(0, at));
    bar.style.transformOrigin = at < 0 ? "left" : "right";
    bar.style.transform = `translateX(${stop * 100}%) scaleX(${1 + STRETCH * Math.abs(at - stop)})`;
  };

  const clearPane = () => {
    visualX = 0;
    pane.style.transform = "";
    pane.style.willChange = "";
  };

  const clearIndicator = (toIndex?: number) => {
    const bar = opts?.indicator?.();
    if (!bar) return;
    bar.style.transformOrigin = "";
    bar.style.transition = "";
    if (toIndex !== undefined && toIndex >= 0)
      bar.style.transform = `translateX(${toIndex * 100}%)`;
  };

  const currentIndex = () => {
    const pages = getPages();
    return pages ? pages.options.findIndex((o) => o.value === pages.value) : -1;
  };

  const reset = (toIndex?: number) => {
    halt();
    dragging = false;
    currentDx = 0;
    clearPane();
    clearIndicator(toIndex);
  };

  const springTo = (
    fromX: number,
    fromV: number,
    spring: Spring,
    kind: "return" | "settle",
    onStep: (x: number) => void,
    onDone: () => void,
  ) => {
    halt();
    if (reducedMotion.matches || (Math.abs(fromX) < 0.5 && Math.abs(fromV) < 35)) {
      onDone();
      return;
    }
    mode = kind;
    pane.style.willChange = "transform";
    const from = { x: fromX, v: fromV };
    const began = performance.now();
    const s = paced(spring, motionScale());
    const tick = (time: number) => {
      const now = springAt(from, 0, s, Math.max(0, time - began) / 1000);
      if (rested(now, 0)) {
        frame = 0;
        mode = "idle";
        onDone();
        return;
      }
      onStep(now.x);
      frame = requestAnimationFrame(tick);
    };
    onStep(fromX);
    frame = requestAnimationFrame(tick);
  };

  pan(pane, {
    start: (e) => {
      if (opts?.disabled?.()) return false;
      const pages = getPages();
      if (!pages || pages.options.length < 2) return false;
      const at = pages.options.findIndex((o) => o.value === pages.value);
      if (at < 0) return false;
      const { clientX } = e.touches[0]!;
      const viewport = typeof innerWidth === "number" ? innerWidth : pane.clientWidth;
      if (clientX < EDGE || (viewport > 0 && clientX > viewport - EDGE)) return false;
      const target = elementOf(e.target);
      if (!target || !freeQuick(target, pane)) return false;
      if (mode !== "idle") reset(at);
      return true;
    },
    take: (_dx, target) => {
      if (opts?.disabled?.()) return false;
      const pages = getPages();
      if (!pages || pages.options.length < 2) return false;
      const at = pages.options.findIndex((o) => o.value === pages.value);
      if (at < 0 || !freeScroll(target, pane)) return false;
      // Read geometry before any style writes to avoid layout thrash.
      width = pane.clientWidth || (typeof innerWidth === "number" ? innerWidth : 0) || 390;
      index = at;
      count = pages.options.length;
      dragging = true;
      currentDx = 0;
      pane.style.willChange = "transform";
      const bar = opts?.indicator?.();
      if (bar) bar.style.transition = "none";
      return true;
    },
    move: (dx) => {
      if (!dragging) return;
      currentDx = dx;
      const canMove = (dx < 0 && index < count - 1) || (dx > 0 && index > 0);
      shift(dragOffset(dx, width, canMove));
      point(dx);
    },
    end: (dx, v) => {
      if (!dragging) return;
      dragging = false;
      currentDx = dx;
      const pages = getPages();
      const at = pages ? pages.options.findIndex((o) => o.value === pages.value) : -1;
      const step = pages && at >= 0 ? adjacentStep(at, pages.options.length, dx, v, width) : 0;
      if (step !== 0 && pages) {
        const nextIndex = at + step;
        const next = pages.options[nextIndex]!;
        clearIndicator(nextIndex);
        pages.onChange(next.value);
        springTo(step * SETTLE_IN, 0, TURN, "settle", shift, clearPane);
        return;
      }
      const canMove = (dx < 0 && index < count - 1) || (dx > 0 && index > 0);
      const startX = dragOffset(dx, width, canMove);
      const startV = v * bandSpeed(dx, canMove ? width : width * EDGE_GIVE);
      const scale = startX ? dx / startX : 0;
      springTo(
        startX,
        startV,
        RETURN,
        "return",
        (x) => {
          shift(x);
          point(x * scale);
        },
        () => reset(at >= 0 ? at : index),
      );
    },
    cancel: () => {
      if (!dragging) return;
      dragging = false;
      const at = currentIndex();
      if (opts?.disabled?.()) {
        reset(at >= 0 ? at : index);
        return;
      }
      const startX = visualX;
      const scale = startX ? currentDx / startX : 0;
      springTo(
        startX,
        0,
        RETURN,
        "return",
        (x) => {
          shift(x);
          point(x * scale);
        },
        () => reset(at >= 0 ? at : index),
      );
    },
  });

  return {
    /** Cancels any active drag or settle animation immediately (e.g. when pinch zoom begins). */
    cancel() {
      const at = currentIndex();
      reset(at >= 0 ? at : index);
    },
    /** Stops any scheduled animation frame when the frame unmounts. */
    destroy() {
      halt();
      dragging = false;
    },
  };
}
