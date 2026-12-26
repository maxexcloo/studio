import { holdFixed, keepPlace, placeOf, restoreNow } from "../../lib/document-scroll";
import { pan } from "../../lib/drag";
import { strip } from "../../lib/strip";
import { desktop, touchOnly } from "../../lib/viewport";
import { fadeIn } from "../../theme/motion";
import { chatAtList, shown as shownChat } from "../chat/current";
import { iteratePath, listing as listingTrail, trail } from "../iterate/shown";
import { dockBar, floatingChrome, indicator, leaving, page, setLeaving, type Page } from "./pages";

/** The screen's edges, where iOS's own swipe goes back and forward. */
const EDGE = 24;
/** How much wider the tab indicator grows as a page is pulled past an end by its own width. */
const STRETCH = 0.4;

/** What takes a sideways touch itself. */
const CONTROLS = "input, textarea, select, canvas, audio, video[controls], [contenteditable]";
/** What lies over the pages while open. */
const OVERLAYS = ".pswp, .popover:not([data-closed]), [role=dialog]:not([inert], [inert] *)";

/** Fast touchstart check with zero style/layout reads. */
const freeQuick = (target: Element) =>
  !target.closest(CONTROLS) && !document.querySelector(OVERLAYS);

/** Checks ancestor touch-action and horizontal scrollers once a horizontal drag actually commits. */
function freeScroll(target: Element, stack: HTMLElement) {
  for (let el: Element | null = target; el && el !== stack; el = el.parentElement) {
    // Dream's title and bar, around the card that takes swipes itself.
    if (el.hasAttribute("data-page-swipe")) return true;
    const { overflowX, touchAction } = getComputedStyle(el);
    if (touchAction === "none" || touchAction === "pan-x") return false;
    if (/auto|scroll/.test(overflowX) && el.scrollWidth > el.clientWidth + 1) return false;
  }
  return true;
}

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
      return (leaving()?.page === "chat" ? leaving()?.path === "/chat" : chatAtList())
        ? "chat:list"
        : `chat:${shownChat() ?? "new"}`;
    if (p === "iterate") return listingTrail() ? "iterate:list" : `iterate:${trail() ?? "new"}`;
    return p;
  };
  const path = (p: Page) => {
    const left = leaving();
    if (left?.page === p) return left.path;
    if (p === "iterate") return iteratePath();
    return p === "chat" && !desktop() && !chatAtList() && shownChat()
      ? `/chat/${shownChat()}`
      : `/${p}`;
  };
  const shift = (e: HTMLElement, x: number) =>
    (e.style.transform = `translate3d(${Math.round(x * 100) / 100}px, 0, 0)`);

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
    b.undo = holdFixed(b.el, actual, -actual);
  };
  /** Draws the page `i` along from home beside it, out of view until it is moved. */
  const show = (i: number, top?: number) => {
    const p = row[home + i];
    if (!i || !p || beside.has(i)) return;
    h.mount(p);
    const e = rowEls[home + i] ?? el(p);
    e.dataset.peek = e.dataset.slide = "";
    beside.set(i, { el: e, undo: () => {} });
    seat(i, top);
  };
  /** Puts the pages beside back; `park` leaves those next to home drawn out of view for the next swipe. */
  const hide = (park: boolean) => {
    for (const [i, { el: e, undo }] of beside) {
      e.style.transform = "";
      if (park && Math.abs(i) === 1) continue;
      undo();
      delete e.dataset.peek;
      delete e.dataset.slide;
      beside.delete(i);
    }
  };

  /** The indicator between the tabs and any shared dock/floating chrome animate 1:1 with the swipe. */
  const point = (x: number) => {
    const at = home - x / step,
      stop = Math.min(row.length - 1, Math.max(0, at)),
      from = rowTabs[Math.floor(stop)]!,
      to = rowTabs[Math.ceil(stop)]!,
      frac = stop % 1;
    const bar = indicator.el;
    if (bar) {
      bar.style.transformOrigin = at < 0 ? "left" : "right";
      bar.style.transform = `translateX(${(from + (to - from) * frac) * 100}%) scaleX(${1 + STRETCH * Math.abs(at - stop)})`;
    }
    const dock = dockBar.el;
    if (dock && dockBar.wantedOn) {
      const fromPage = row[Math.floor(stop)]!,
        toPage = row[Math.ceil(stop)]!;
      const a = dockBar.wantedOn(fromPage) ? 1 : 0,
        b = dockBar.wantedOn(toPage) ? 1 : 0;
      if (a !== b) {
        const vis = a + (b - a) * frac;
        const { style } = dock;
        style.transition = "none";
        style.visibility = vis > 0.01 ? "visible" : "hidden";
        style.opacity = String(Math.round(vis * 1000) / 1000);
        style.transform =
          vis >= 0.999
            ? ""
            : `translate3d(0, ${Math.round((1 - vis) * 28 * 10) / 10}px, 0) scale(${(0.97 + 0.03 * vis).toFixed(4)})`;
        style.pointerEvents = "none";
      } else if (dock.style.transition === "none") {
        dock.style.transition =
          dock.style.visibility =
          dock.style.opacity =
          dock.style.transform =
          dock.style.pointerEvents =
            "";
      }
    }
    const pill = floatingChrome.el;
    if (pill) {
      const fade = Math.max(0, 1 - Math.min(1, Math.abs(x / step) * 2));
      pill.style.transition = "none";
      pill.style.opacity = String(Math.round(fade * 1000) / 1000);
    }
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
      if (!desktop() && leaving()?.page !== p) keepPlace(key(p), beside.get(i)!.el.scrollTop);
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
    const e = homeEl ?? el(page()),
      { top, bottom } = rect ?? e.getBoundingClientRect();
    const undo = desktop() ? () => {} : holdFixed(e, -top, bottom - innerHeight);
    e.dataset.slide = "";
    if (indicator.el) indicator.el.style.transition = "none";
    release = () => {
      undo();
      delete e.dataset.slide;
      e.style.transform = "";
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
    if (dockBar.el) {
      const { style } = dockBar.el;
      style.transition =
        style.visibility =
        style.opacity =
        style.transform =
        style.pointerEvents =
          "";
    }
    if (floatingChrome.el) {
      const { style } = floatingChrome.el;
      style.transition = style.opacity = style.transform = "";
    }
    active = false;
    setLeaving(undefined);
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
    restoreNow();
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
      // A swipe's page leaves its place beside before the change's effects measure it, so the
      // frame lays out once.
      const landed = opening;
      if (landed) clear();
      // After every effect of the change and before it is painted, so the new page takes the
      // window, its place and the swipe's in one frame.
      queueMicrotask(() => {
        if (landed) return restoreNow();
        if (was && !opening && leaving() && stack.clientWidth) return slide(was);
        const slid = active;
        clear();
        // Only once the page is back in the flow is there room to scroll to its place.
        if (slid) restoreNow();
        else if (was && !touchOnly) fadeIn(el(page()));
      });
    },
  };
}
