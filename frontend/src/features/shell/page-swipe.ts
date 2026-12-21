import { holdFixed, keepPlace, placeOf, restoreNow } from "../../lib/document-scroll";
import { pan } from "../../lib/drag";
import { strip } from "../../lib/strip";
import { desktop, touchOnly } from "../../lib/viewport";
import { fadeIn } from "../../theme/motion";
import { shown as shownChat } from "../chat/current";
import { indicator, leaving, page, setLeaving, type Page } from "./pages";

/** The screen's edges, where iOS's own swipe goes back and forward. */
export const EDGE = 24;
/** How much wider the tab indicator grows as a page is pulled past an end by its own width. */
const STRETCH = 0.4;

/** What takes a sideways touch itself. */
const CONTROLS = "input, textarea, select, canvas, audio, video[controls], [contenteditable]";
/** What lies over the pages while open. */
const OVERLAYS = ".pswp, .popover:not([data-closed]), [role=dialog]:not([inert] *)";

/** Whether nothing between the touched element and `stack` takes a drag itself. */
export function free(target: Element, stack: HTMLElement) {
  if (target.closest(CONTROLS) || document.querySelector(OVERLAYS)) return false;
  for (let el: Element | null = target; el && el !== stack; el = el.parentElement) {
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
    home = 0,
    width = 0,
    step = 0,
    active = false,
    opening = false;
  const beside = new Map<number, { el: HTMLElement; undo: () => void }>();
  let release: (() => void) | undefined;

  const el = (p: Page) => stack.children[pages().indexOf(p)] as HTMLElement;
  // On a phone, pages scroll with the window and the chat open in Chat is beside its list.
  const key = (p: Page) => (p === "chat" ? `chat:${shownChat() ?? "new"}` : p);
  const path = (p: Page) => {
    const left = leaving();
    if (left?.page === p) return left.path;
    return p === "chat" && !desktop() && shownChat() ? `/chat/${shownChat()}` : `/${p}`;
  };
  const shift = (e: HTMLElement, x: number) =>
    (e.style.transform = `translate3d(${Math.round(x * 100) / 100}px, 0, 0)`);

  /** Draws the page `i` along from home beside it, scrolled to `top` or where it was left. */
  const show = (i: number, top?: number) => {
    const p = row[home + i];
    if (!i || !p || beside.has(i)) return;
    h.mount(p);
    const e = el(p);
    e.dataset.peek = e.dataset.slide = "";
    let undo = () => {};
    if (!desktop()) {
      e.scrollTop =
        top ?? placeOf(key(p)) ?? (p === "chat" || p === "iterate" ? e.scrollHeight : 0);
      undo = holdFixed(e, e.scrollTop, -e.scrollTop);
    }
    beside.set(i, { el: e, undo });
  };
  const hide = () => {
    for (const { el: e, undo } of beside.values()) {
      undo();
      delete e.dataset.peek;
      delete e.dataset.slide;
      e.style.transform = "";
    }
    beside.clear();
  };

  /** The indicator between the tabs of the two pages in view, stretching at either end. */
  const point = (x: number) => {
    const bar = indicator.el;
    if (!bar) return;
    const at = home - x / step,
      stop = Math.min(row.length - 1, Math.max(0, at)),
      tab = (i: number) => pages().indexOf(row[i]!),
      from = tab(Math.floor(stop)),
      to = tab(Math.ceil(stop));
    bar.style.transformOrigin = at < 0 ? "left" : "right";
    bar.style.transform = `translateX(${(from + (to - from) * (stop % 1)) * 100}%) scaleX(${1 + STRETCH * Math.abs(at - stop)})`;
  };
  const place = (x: number) => {
    shift(el(row[home]!), x);
    for (let i = -home; i < row.length - home; i++) if (Math.abs(x + i * step) < width) show(i);
    for (const [i, { el: e }] of beside) shift(e, x + i * step);
    point(x);
  };

  const slider = strip({
    place,
    rest: (i) => {
      const p = row[home + i]!;
      if (!i) return clear();
      opening = true;
      if (!desktop() && leaving()?.page !== p) keepPlace(key(p), beside.get(i)!.el.scrollTop);
      h.open(path(p));
    },
  });

  /** Lays the pages out with the shown one at `x`, moving at `v`. */
  const arrange = (list: Page[], x = 0, v = 0) => {
    row = list;
    home = row.indexOf(page());
    width = stack.clientWidth;
    step = slider.set(width, -home, row.length - 1 - home, { x, v });
  };
  /** Lifts the shown page out of the window's scroll, keeping its fixed parts where they are. */
  const lift = () => {
    active = true;
    const e = el(page()),
      { top, bottom } = e.getBoundingClientRect();
    const undo = desktop() ? () => {} : holdFixed(e, -top, bottom - innerHeight);
    e.dataset.slide = "";
    if (indicator.el) indicator.el.style.transition = "none";
    release = () => {
      undo();
      delete e.dataset.slide;
      e.style.transform = "";
    };
  };
  const clear = () => {
    slider.stop();
    hide();
    release?.();
    release = undefined;
    opening = false;
    if (active && indicator.el) {
      const { style } = indicator.el;
      style.transform = `translateX(${pages().indexOf(page()) * 100}%)`;
      style.transformOrigin = style.transition = "";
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
    arrange(Math.abs(along) > 1 ? pair : list);
    arrange(row, at + way * step, v);
    lift();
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
      return pages().includes(page()) && free(e.target as Element, stack);
    },
    take: (dx) => {
      // Only mount and peek the neighbour once a horizontal swipe actually commits, not on every tap or scroll.
      arrange(pages());
      const dir = dx > 0 ? -1 : 1;
      show(dir);
      const b = beside.get(dir);
      if (b) shift(b.el, dir * step);
      lift();
      slider.grab();
      return true;
    },
    move: slider.drag,
    end: slider.release,
    cancel: () => slider.release(0, 0),
    leave: clear,
  });

  return {
    /** The page has changed from `was`: by a swipe coming to rest, a tab or a link. */
    changed(was: Page | undefined) {
      // After every effect of the change and before it is painted, so the new page takes the
      // window, its place and the swipe's in one frame.
      queueMicrotask(() => {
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
