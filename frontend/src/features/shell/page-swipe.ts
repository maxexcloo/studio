import { holdFixed, placeOf } from "../../lib/document-scroll";
import { drag, flung } from "../../lib/drag";
import { desktop } from "../../lib/viewport";
import { animate, reducedMotion, SLIDE, SNAP } from "../../theme/motion";
import { shown as shownChat } from "../chat/current";
import { indicator, page, type Page } from "./pages";

/** The screen's edges, where iOS's own swipe goes back and forward. */
const EDGE = 24;
/** A release speed in px/ms that, against the drag, calls it off. */
const BACK = 0.35;
/** A page settles within these times (ms), at the finger's speed where they allow. */
const LEAVE = { min: 160, max: 320 };
/** How many times its average speed `--ease-out` starts at, so a slide carries on at the finger's. */
const LAUNCH = 4;

/** What takes a sideways touch itself. */
const CONTROLS = "input, textarea, select, canvas, audio, video[controls], [contenteditable]";
/** What lies over the pages while open. */
const OVERLAYS = ".pswp, .popover:not([data-closed]), [role=dialog]:not([inert] *)";

/** Whether nothing between the touched element and the pages takes a sideways drag itself. */
function free(target: Element, stack: HTMLElement) {
  if (target.closest(CONTROLS) || document.querySelector(OVERLAYS)) return false;
  for (let el: Element | null = target; el && el !== stack; el = el.parentElement) {
    const { overflowX, touchAction } = getComputedStyle(el);
    if (touchAction === "none") return false;
    if (/auto|scroll/.test(overflowX) && el.scrollWidth > el.clientWidth + 1) return false;
  }
  return true;
}

/** Past the first or last page a drag gives way ever less, as a scroller's end does. */
export const band = (x: number, width: number) => (x * 0.3 * width) / (width + 0.3 * Math.abs(x));

/** Whether letting go `x` px along, at `v` px/ms, opens the page beside. */
export const turns = (x: number, v: number, width: number) =>
  flung(x, v, width / 3) && !(Math.sign(v) === -Math.sign(x) && Math.abs(v) > BACK);

/** How long (ms) the rest of a page's slide takes, so it carries on at the finger's speed. */
export const carry = (rest: number, v: number) =>
  Math.min(LEAVE.max, Math.max(LEAVE.min, (LAUNCH * rest) / Math.max(Math.abs(v), 0.01)));

/**
 * Swipes sideways between the header's pages on touch screens: the shown page follows the finger
 * with the page beside it and the tab indicator, then slides on or springs back. Only transforms
 * change as it moves, once a frame. The pages are `stack`'s children in `pages` order; `open` takes
 * the new page's address once it has slid in, and `clear` runs as the page changes.
 */
export function pageSwipe(stack: HTMLElement, pages: () => Page[], open: (path: string) => void) {
  let at = -1,
    width = 0,
    x = 0,
    start = 0,
    side = 0,
    target: Element,
    current: HTMLElement | undefined,
    beside: HTMLElement | undefined,
    undo: (() => void)[] = [],
    running: Animation[] = [],
    finish: (() => void) | undefined;

  // On a phone, pages scroll with the window and the chat open in Chat is beside its list.
  const key = (p: Page) => (p === "chat" ? `chat:${shownChat() ?? "new"}` : p);
  const path = (p: Page) =>
    p === "chat" && !desktop() && shownChat() ? `/chat/${shownChat()}` : `/${p}`;
  const tab = (i: number) => `translateX(${i * 100}%)`;

  const hide = () => {
    if (!beside) return;
    delete beside.dataset.peek;
    beside.style.transform = "";
    beside = undefined;
  };
  const clear = () => {
    finish = undefined;
    for (const a of running) a.cancel();
    running = [];
    if (!current) return;
    hide();
    current.style.transform = "";
    current = undefined;
    for (const u of undo) u();
    undo = [];
    if (indicator.el) {
      indicator.el.style.transform = tab(pages().indexOf(page()));
      indicator.el.style.transition = "";
    }
  };

  /** Shows the page on the side the drag uncovers, if there is one, where it was left. */
  const peek = (to: number) => {
    side = to;
    hide();
    const p = pages()[at + to];
    if (!to || !p) return;
    beside = stack.children[at + to] as HTMLElement;
    beside.dataset.peek = "";
    if (desktop()) return;
    beside.scrollTop = placeOf(key(p)) ?? (p === "chat" ? beside.scrollHeight : 0);
    const top = beside.scrollTop;
    undo.push(holdFixed(beside, top, -top));
  };
  const move = (dx: number) => {
    if (!current) return;
    if (Math.sign(dx) !== -side) peek(-Math.sign(dx));
    x = beside ? Math.max(-width, Math.min(width, dx)) : band(dx, width);
    current.style.transform = `translate3d(${x}px, 0, 0)`;
    if (!beside) return;
    beside.style.transform = `translate3d(${x + side * width}px, 0, 0)`;
    if (indicator.el) indicator.el.style.transform = tab(at - x / width);
  };
  /** Slides both pages and the indicator to rest, the shown page at `to`, then runs `done`. */
  const slide = (to: number, timing: typeof SLIDE, done: () => void) => {
    finish = done;
    if (reducedMotion.matches || !current) return done();
    const px = (n: number) => `translate3d(${n}px, 0, 0)`;
    running = [animate(current, { transform: [px(x), px(to)] }, timing)];
    if (beside) {
      const off = side * width;
      running.push(animate(beside, { transform: [px(x + off), px(to + off)] }, timing));
      if (indicator.el)
        running.push(
          animate(indicator.el, { transform: [tab(at - x / width), tab(at - to / width)] }, timing),
        );
    }
    void Promise.all(running.map((a) => a.finished)).then(
      () => finish === done && done(),
      () => {},
    );
  };
  const back = () => current && slide(0, SNAP, clear);

  drag(stack, {
    axis: "x",
    start: (e) => {
      if (e.pointerType !== "touch" || e.clientX < EDGE || e.clientX > innerWidth - EDGE)
        return false;
      target = e.target as Element;
      // A touch during a slide lands it at once, so quick swipes follow each other.
      finish?.();
      return true;
    },
    take: (d) => {
      at = pages().indexOf(page());
      if (at < 0 || !free(target, stack)) return false;
      clear();
      width = stack.clientWidth;
      current = stack.children[at] as HTMLElement;
      const { top, bottom } = current.getBoundingClientRect();
      if (!desktop()) undo.push(holdFixed(current, -top, bottom - innerHeight));
      if (indicator.el) indicator.el.style.transition = "none";
      side = 0;
      // Moves from where the drag picked its axis, so the page doesn't jump.
      start = d.x;
      return true;
    },
    move: (d) => move(d.x - start),
    end: (d) => {
      const p = pages()[at + side];
      if (!current || !beside || !p || !turns(x, d.vx, width)) return back();
      slide(
        -side * width,
        { duration: carry(width - Math.abs(x), d.vx), easing: SLIDE.easing },
        () => {
          finish = undefined;
          open(path(p));
        },
      );
    },
    cancel: back,
  });
  return { clear };
}
