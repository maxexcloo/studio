import { flush } from "solid-js";

import { inSession, listing, trail } from "../../app/openers/trails";
import {
  indicator,
  leaving,
  page,
  setFront,
  setLanded,
  setLeaving,
  type Page,
  wentBackTo,
} from "../../app/pages/pages";
import { pan } from "../../lib/gestures/drag";
import { CONTROLS, EDGE, freeScroll, OVERLAYS, pointIndicator } from "../../lib/gestures/page-pan";
import { strip } from "../../lib/gestures/strip";
import { returning } from "../../lib/history/back";
import { fadeIn } from "../../lib/screen/motion";
import { desktop, touchOnly } from "../../lib/screen/viewport";
import { holdFixed, keepPlace, placeOf, restoreNow } from "../../lib/scroll/document-scroll";
import { chatPath, shown as shownChat } from "../chat/conversation/current";

/** Fast touchstart check with zero style/layout reads. */
const freeQuick = (target: Element) =>
  !target.closest(CONTROLS) && !document.querySelector(OVERLAYS);

/**
 * Slides sideways between the header's pages on touch screens: the pages and the tab indicator
 * follow the finger, then spring into place at its speed, and a finger can catch them on the way. A
 * tap on a tab slides the same way. The pages are `stack`'s children in `pages` order; `mount` fills
 * one that hasn't shown yet and `open` takes the new page's address once it has come to rest.
 */
export function pageSwipe(
  stack: HTMLElement,
  pages: () => Page[],
  h: { mount: (p: Page) => void; open: (path: string) => void },
) {
  // The pages from left to right, `home` being the shown one, which alone is in the page's flow.
  let row: Page[] = [],
    rowEls: HTMLElement[] = [],
    rowTabs: number[] = [],
    homeEl: HTMLElement | undefined,
    home = 0,
    width = 0,
    step = 0,
    active = false,
    opening = false;
  const beside = new Map<number, { el: HTMLElement; top?: number; undo: () => void }>();
  let release: (() => void) | undefined;

  const el = (p: Page) => stack.children[pages().indexOf(p)] as HTMLElement;
  // On a phone, pages scroll with the window and Chat/Iterate key each thread or trail separately.
  const key = (p: Page) => {
    if (p === "chat")
      return (leaving()?.page === "chat" ? leaving()?.path === "/chat" : listing())
        ? "chat:list"
        : inSession()
          ? `iterate:${trail()}`
          : `chat:${shownChat() ?? "new"}`;
    return p;
  };
  const path = (p: Page) => {
    const left = leaving();
    if (left?.page === p) return left.path;
    return p === "chat" ? chatPath() : `/${p}`;
  };
  const across = (x: number) => `translate3d(${Math.round(x * 100) / 100}px, 0, 0)`;
  /** Moves a page to `x`, a phone's bars staying where they are; without `x` it goes back to its place. */
  const shift = (e: HTMLElement, x?: number) => {
    e.style.transform = x === undefined ? "" : across(x);
    for (const bar of e.getElementsByClassName("page-bar") as HTMLCollectionOf<HTMLElement>)
      bar.style.transform = x === undefined || desktop() ? "" : across(-x);
  };

  /** Scrolls the page drawn `i` along from home to `top` or where it was left, its fixed parts held in view. */
  const seat = (i: number, top?: number) => {
    const b = beside.get(i);
    if (!b || desktop()) return;
    const p = row[home + i]!;
    const target =
      top ?? placeOf(key(p)) ?? (/^(chat|iterate):(?!list$)/.test(key(p)) ? b.el.scrollHeight : 0);
    if (b.el.scrollTop !== target) b.el.scrollTop = target;
    const actual = b.el.scrollTop;
    if (actual === b.top) return;
    b.undo();
    b.top = actual;
    b.undo = holdFixed(b.el, actual);
  };
  /** Draws the page `i` along from home beside it, out of view until it is moved. */
  const show = (i: number, top?: number) => {
    const p = row[home + i];
    if (!i || !p || beside.has(i)) return;
    const e = rowEls[home + i] ?? el(p);
    // Drawn before it mounts, so what it builds at once from data already read has a width to lay out in.
    e.dataset.peek = e.dataset.slide = "";
    h.mount(p);
    beside.set(i, { el: e, undo: () => {} });
    seat(i, top);
  };
  /** Puts the pages beside back; `park` leaves those next to home drawn out of view for the next swipe. */
  const hide = (park: boolean) => {
    for (const [i, { el: e, undo }] of beside) {
      shift(e);
      if (park && Math.abs(i) === 1) continue;
      undo();
      delete e.dataset.peek;
      delete e.dataset.slide;
      beside.delete(i);
    }
  };

  /** The indicator follows between the tabs, and the bars change over to the nearest page's halfway. */
  const point = (x: number) => {
    const at = home - x / step,
      stop = Math.min(row.length - 1, Math.max(0, at)),
      from = rowTabs[Math.floor(stop)]!,
      to = rowTabs[Math.ceil(stop)]!;
    if (indicator.el) pointIndicator(indicator.el, from + (to - from) * (stop % 1), at - stop);
    setFront(row[Math.round(stop)]);
  };
  const place = (x: number) => {
    if (homeEl) shift(homeEl, x);
    for (let i = -home; i < row.length - home; i++) if (Math.abs(x + i * step) < width) show(i);
    for (const [i, { el: e }] of beside) shift(e, x + i * step);
    point(x);
  };

  const slider = strip({
    place,
    rest: (i) => {
      const p = row[home + i]!;
      if (!i) return clear(touchOnly);
      opening = true;
      // A page left before keeps that place: one still filling may not have been tall enough to reach it.
      if (!desktop() && leaving()?.page !== p && placeOf(key(p)) === undefined)
        keepPlace(key(p), beside.get(i)!.el.scrollTop);
      h.open(path(p));
    },
  });

  /** Lays the pages out with the shown one at `x`, moving at `v`. */
  const arrange = (list: Page[], x = 0, v = 0, measuredWidth?: number) => {
    const all = pages();
    row = list;
    home = row.indexOf(page());
    rowTabs = row.map((p) => all.indexOf(p));
    rowEls = rowTabs.map((idx) => stack.children[idx] as HTMLElement);
    homeEl = rowEls[home];
    width = measuredWidth ?? stack.clientWidth;
    step = slider.set(width, -home, row.length - 1 - home, { x, v });
  };
  /** Lifts the shown page out of the window's scroll, keeping its fixed parts where they are. */
  const lift = (rect?: DOMRect) => {
    active = true;
    const e = homeEl ?? el(page());
    const undo =
      document.documentElement.dataset.scroll === "page"
        ? holdFixed(e, -(rect ?? e.getBoundingClientRect()).top)
        : () => {};
    e.dataset.slide = "";
    if (indicator.el) indicator.el.style.transition = "none";
    release = () => {
      undo();
      delete e.dataset.slide;
      shift(e);
    };
  };
  const clear = (park = false) => {
    slider.stop();
    hide(park);
    release?.();
    release = undefined;
    opening = false;
    if (active && indicator.el) {
      const { style } = indicator.el;
      style.transform = `translateX(${pages().indexOf(page()) * 100}%)`;
      style.transformOrigin = style.transition = "";
    }
    active = false;
    setFront(undefined);
    setLeaving(undefined);
  };

  /** Puts the window at the shown page's place, once the page is back in the flow, and says so. */
  const land = () => {
    restoreNow();
    setLanded(page());
  };

  /** Slides from what shows now to the page a tab has just opened. */
  const slide = (was: Page) => {
    const list = pages(),
      { x, v } = slider.now;
    // Mid-slide, what shows is the page nearest the middle.
    const near = active ? Math.min(row.length - 1, Math.max(0, home + Math.round(-x / step))) : 0;
    const from = active ? row[near]! : was,
      at = active ? x + (near - home) * step : 0,
      top = active && near !== home ? el(from).scrollTop : leaving()?.top;
    const left = leaving();
    clear();
    setLeaving(left);
    land();
    // The page measures itself now, before the slide writes.
    flush();
    const along = list.indexOf(page()) - list.indexOf(from),
      way = Math.sign(along);
    // A page further along the bar slides in next to the one it replaces.
    const pair = way > 0 ? [from, page()] : [page(), from];
    const measuredWidth = stack.clientWidth;
    const rect = el(page()).getBoundingClientRect();
    const nextRow = Math.abs(along) > 1 ? pair : list;
    arrange(nextRow, 0, v, measuredWidth);
    arrange(nextRow, at + way * step, v, measuredWidth);
    lift(rect);
    if (way) show(-way, top);
    place(slider.now.x);
    slider.turn(0);
  };

  pan(stack, {
    start: (e) => {
      const { clientX } = e.touches[0]!;
      if (opening || clientX < EDGE || clientX > innerWidth - EDGE) return false;
      if (slider.moving) {
        // Near rest, finish the settle immediately so a tap on the arrived page isn't swallowed.
        if (slider.nearRest) {
          slider.landNow();
          return false;
        }
        slider.grab();
        return "caught";
      }
      // On a phone Chat's own swipes go to its list and back (`features/chat/pane-swipe.ts`).
      if (page() === "chat" && !desktop()) return false;
      return pages().includes(page()) && freeQuick(e.target as Element);
    },
    take: (dx, target) => {
      if (!freeScroll(target, stack)) return false;
      // Read geometry before any DOM mutation to avoid write-then-read layout thrash.
      const measuredWidth = stack.clientWidth;
      const rect = desktop() ? undefined : el(page()).getBoundingClientRect();
      arrange(pages(), 0, 0, measuredWidth);
      const dir = dx > 0 ? -1 : 1;
      show(dir);
      // One drawn ahead may have filled since; read before the lift writes.
      seat(dir);
      lift(rect);
      const b = beside.get(dir);
      if (b) shift(b.el, dir * step);
      slider.grab();
      return true;
    },
    move: slider.drag,
    end: slider.release,
    cancel: () => slider.release(0, 0),
  });

  return {
    /**
     * Draws `p`, a page next to the shown one, beside it out of view, so a swipe finds it laid out
     * and painted and only has to move it. False while the pages move.
     */
    ready(p: Page) {
      if (active) return false;
      arrange(pages());
      show(row.indexOf(p) - home);
      return true;
    },
    /** The page has changed from `was`: by a swipe coming to rest, a tab or a link. */
    changed(was: Page | undefined) {
      // Wait until Solid commits data-hidden on the old and new pages before releasing slide
      // transforms, so the old page never flickers back for a frame before restoreNow runs.
      const swiped = opening,
        back = returning() || wentBackTo(page());
      queueMicrotask(() => {
        if (swiped) {
          clear();
          return land();
        }
        if (was && !opening && leaving() && stack.clientWidth) return slide(was);
        const slid = active;
        clear();
        // Once the page is back in the flow there is room to scroll to its place, before it is painted.
        land();
        if (was && !slid && !touchOnly && !back) fadeIn(el(page()));
      });
    },
  };
}
