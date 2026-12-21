import { createEffect, onSettled } from "solid-js";

import { holdFixed, restoreNow } from "../../lib/document-scroll";
import { pan } from "../../lib/drag";
import { GAP, strip } from "../../lib/strip";
import { desktop } from "../../lib/viewport";
import { fadeIn } from "../../theme/motion";
import { EDGE, freeQuick, freeScroll } from "./page-swipe";
import { page, type Page } from "./pages";

/** The pane out of view, kept drawn beside the shown one so a drag finds it ready. */
export const BESIDE =
  "fixed inset-x-0 top-(--shell-top) bottom-0 overflow-hidden *:[--shell-top:0px] not-data-slide:invisible not-data-slide:[content-visibility:hidden]";

/**
 * A phone's list and its open item, one showing at a time in the page's flow so the window scrolls
 * it, as Chat's and Iterate's: a sideways drag slides the other in beside it, and one carried far
 * enough or flicked shows it. The screen's edges, fields and sideways scrollers keep their own
 * gestures, as between pages (page-swipe.ts).
 */
export function usePaneSwipe(o: {
  page: Page;
  /** What holds both panes, with `touch-pan-y`. */
  root: () => HTMLElement;
  list: () => HTMLElement;
  item: () => HTMLElement;
  atList: () => boolean;
  /** Where the list (`listed`) or the item was left, if known; the item otherwise opens at its end. */
  placeOf: (listed: boolean) => number | undefined;
  /** Keeps where the other pane sits as it takes over. */
  keepPlace: (listed: boolean, top: number) => void;
  /** Shows the list, or the item, once the slide has come to rest. */
  show: (list: boolean) => void;
}) {
  let letGo: (() => void) | undefined;
  let fromEl: HTMLElement | undefined,
    toEl: HTMLElement | undefined,
    stepOffset = 0;
  // The shown pane, then the other, `side` along from it.
  const panes = () => (o.atList() ? [o.list(), o.item()] : [o.item(), o.list()]);
  const side = () => (o.atList() ? 1 : -1);
  const slider = strip({
    place: (x) => {
      if (!fromEl || !toEl) return;
      const rx = Math.round(x * 100) / 100;
      fromEl.style.transform = `translate3d(${rx}px, 0, 0)`;
      toEl.style.transform = `translate3d(${rx + stepOffset}px, 0, 0)`;
    },
    rest: (i) => {
      if (!i) return reset();
      o.keepPlace(!o.atList(), (toEl ?? panes()[1]!).scrollTop);
      o.show(!o.atList());
    },
  });
  const reset = () => {
    slider.stop();
    letGo?.();
    letGo = undefined;
    fromEl = toEl = undefined;
  };
  /** Brings the other pane in beside the shown one, where it was left or at the item's end. */
  const lift = () => {
    const [from, to] = panes() as [HTMLElement, HTMLElement],
      { top, bottom } = from.getBoundingClientRect();
    fromEl = from;
    toEl = to;
    stepOffset = side() * (innerWidth + GAP);
    from.dataset.slide = to.dataset.slide = "";
    const saved = o.placeOf(!o.atList());
    const targetTop = saved ?? (o.atList() ? to.scrollHeight : 0);
    if (to.scrollTop !== targetTop) to.scrollTop = targetTop;
    const undo = [
      holdFixed(from, -top, bottom - innerHeight),
      holdFixed(to, targetTop, -targetTop),
    ];
    letGo = () => {
      for (const u of undo) u();
      for (const p of [from, to]) {
        delete p.dataset.slide;
        p.style.transform = "";
      }
    };
  };
  // The other pane has taken over, or another page has: once every effect has run, in the same frame.
  createEffect(
    () => [o.atList(), page()] as const,
    ([listed, at], was) =>
      queueMicrotask(() => {
        if (!letGo) {
          // A tap rather than a swipe changed the pane.
          if (!desktop() && was && at === o.page && was[1] === at && was[0] !== listed)
            fadeIn(panes()[0]!);
          return;
        }
        reset();
        restoreNow();
      }),
  );
  onSettled(() => {
    const root = o.root();
    pan(root, {
      start: (e) => {
        const { clientX } = e.touches[0]!;
        if (desktop() || clientX < EDGE || clientX > innerWidth - EDGE) return false;
        if (!slider.moving) return !letGo && freeQuick(e.target as Element);
        if (slider.nearRest) {
          slider.landNow();
          return false;
        }
        slider.grab();
        return "caught";
      },
      // Only toward the other pane: leftwards from the list, rightwards from the item. The other way
      // is a swipe between pages (page-swipe.ts).
      take: (dx, target) => {
        if (Math.sign(dx) === side() || !freeScroll(target, root)) return false;
        lift();
        slider.set(innerWidth, Math.min(0, side()), Math.max(0, side()));
        slider.grab();
        return true;
      },
      move: slider.drag,
      end: slider.release,
      cancel: () => slider.release(0, 0),
    });
  });
}
