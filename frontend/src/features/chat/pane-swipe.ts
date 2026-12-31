import { page } from "../../app/pages/pages";
import { pan } from "../../lib/gestures/drag";
import { CONTROLS, EDGE, freeScroll, OVERLAYS } from "../../lib/gestures/page-pan";
import { strip } from "../../lib/gestures/strip";
import { desktop } from "../../lib/screen/viewport";
import { placeOf, restoreNow } from "../../lib/scroll/document-scroll";

/**
 * On a phone, slides sideways between the open chat or session and the list, which lies to its right:
 * a left swipe brings the list in and a right one goes back to what is open, in place of the page
 * swipes every other page has (`features/shell/page-swipe.ts`), and by the same strip and spring. The
 * pane beside is drawn over the screen where it was left, so landing changes nothing.
 */
export function paneSwipe(
  root: HTMLElement,
  h: {
    /** What is open and the list. */
    panes: () => { open?: HTMLElement; list?: HTMLElement };
    listed: () => boolean;
    /** The window's owner while the list shows, whose place it is drawn at. */
    key: string;
    /** The composer beneath a session, which lies outside the page and moves with it. */
    dock: () => HTMLElement | null | undefined;
    /** Opens the list, or what was open, once it has come to rest. */
    go: (list: boolean) => void;
  },
) {
  let shown: HTMLElement | undefined,
    beside: HTMLElement | undefined,
    dock: HTMLElement | undefined,
    // Where the pane beside lies: the list after what is open, and that before the list.
    side = 1,
    step = 0,
    opening = false;
  const shift = (el: HTMLElement | undefined, x: number) => {
    if (el) el.style.transform = `translate3d(${Math.round(x * 100) / 100}px, 0, 0)`;
  };
  const clear = () => {
    slider.stop();
    if (beside) {
      // As its page has it, whether it landed or went back.
      beside.hidden = beside === h.panes().list ? !h.listed() : h.listed();
      delete beside.dataset.beside;
      beside.style.transform = "";
    }
    if (shown) shown.style.transform = "";
    if (dock) {
      const { style } = dock;
      style.transform = "";
      // It goes at once, having slid away already.
      requestAnimationFrame(() => (style.transition = ""));
    }
    shown = beside = dock = undefined;
    opening = false;
  };
  const slider = strip({
    place: (x) => {
      shift(shown, x);
      shift(beside, x + side * step);
      shift(dock, x);
    },
    rest: (i) => {
      if (!i || !shown) return clear();
      opening = true;
      h.go(!h.listed());
    },
  });
  /** Draws the pane beside the shown one, out of view until it moves. */
  const draw = () => {
    const { open, list } = h.panes(),
      listed = h.listed();
    shown = listed ? list : open;
    beside = listed ? open : list;
    if (!shown || !beside) return false;
    side = listed ? -1 : 1;
    step = slider.set(root.clientWidth, Math.min(0, side), Math.max(0, side));
    if (!listed) dock = h.dock() ?? undefined;
    if (dock) dock.style.transition = "none";
    beside.dataset.beside = "";
    beside.hidden = false;
    shift(beside, side * step);
    if (!listed) beside.scrollTop = placeOf(h.key) ?? 0;
    return true;
  };
  pan(root, {
    start: (e) => {
      const { clientX, target } = { clientX: e.touches[0]!.clientX, target: e.target as Element };
      if (desktop() || page() !== "chat" || opening) return false;
      // Still sliding in as a page, it is the page swipe's to catch.
      if (root.closest("[data-slide]")) return false;
      if (clientX < EDGE || clientX > innerWidth - EDGE) return false;
      if (slider.moving) {
        // Near rest it lands, so a tap on what arrived isn't swallowed.
        if (slider.nearRest) {
          slider.landNow();
          return false;
        }
        slider.grab();
        return "caught";
      }
      return !target.closest(CONTROLS) && !document.querySelector(OVERLAYS);
    },
    take: (_, target) => {
      if (!freeScroll(target, root) || !draw()) return false;
      slider.grab();
      return true;
    },
    move: slider.drag,
    end: slider.release,
    cancel: () => slider.release(0, 0),
  });
  return {
    /** The page went to its list or left it, by a swipe that came to rest or any other way. */
    changed: () =>
      // Once both panes have taken their new places, and before they are painted.
      queueMicrotask(() => {
        if (!shown) return;
        clear();
        restoreNow();
      }),
    /** Another page shows. */
    clear,
  };
}
