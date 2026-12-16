import { useLocation, useNavigate } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import {
  createEffect,
  createSignal,
  For,
  Loading,
  onSettled,
  Show,
  untrack,
  type Component,
} from "solid-js";

import { desktop } from "../../lib/viewport";
import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { shown } from "../chat/current";
import { Gallery } from "../gallery/gallery";
import { holdsSwipes, isPage, page, TABS, usePages, type Page } from "./pages";
import { screens } from "./preload";
import { warmPages } from "./warm";

const VIEWS: Record<Page, Component> = {
  chat: screens.chat,
  images: () => <Gallery kind="image" />,
  videos: () => <Gallery kind="video" />,
  dream: screens.dream,
};

/** Warms the other screens once the page it sits in has shown; a gallery waits for its first thumbnail instead. */
function Warm() {
  onSettled(warmPages);
  return null;
}

/** The tab indicator, moved by the pager's scroll position rather than by the selected tab. */
export let indicator: HTMLSpanElement | undefined;
export const setIndicator = (el: HTMLSpanElement) => (indicator = el);

/**
 * Pages side by side in a CSS scroll-snap pager; each keeps its own scroll and mounts on first
 * visit or as a swipe uncovers it. Only a swipe animates the pager; a tab switches at once and the
 * indicator springs there.
 */
export function Pager() {
  const pages = usePages();
  const navigate = useNavigate();
  const location = useLocation();
  const [visited, setVisited] = createSignal<Page[]>([]);
  // The page the pager last came to rest on: a page that holds swipes stops the pager only once
  // it has settled there, so a swipe onto it still lands.
  const [rest, setRest] = createSignal<Page>();
  // Desktop never swipes, so a stray scroll (a jump while hidden) must not make the shown page inert.
  const current = () => (desktop() ? page() : (rest() ?? page()));
  const held = () => holdsSwipes(rest() ?? page());
  let el!: HTMLDivElement;
  const jump = (p: Page) =>
    el.scrollTo({
      left: untrack(pages).indexOf(p) * el.clientWidth,
      behavior: "instant",
    });
  // Pages appearing or going (a plugin off) move every page's offset.
  createEffect(
    () => pages().length,
    () => void requestAnimationFrame(() => jump(page())),
  );
  let first = true;
  const mount = (ps: Page[]) => setVisited((v) => [...v, ...ps.filter((p) => !v.includes(p))]);
  // Settings and Library cover the pager, so a link straight to one mounts no page beneath it.
  createEffect(
    () => (/^\/(settings|library)(\/|$)/.test(location.pathname) ? undefined : page()),
    (p) => {
      if (!p || untrack(visited).includes(p)) return;
      // The first page mounts at once; a later one mounts after the next paint, so a tap's tab and
      // indicator respond within a frame rather than waiting for the page to build.
      if (!untrack(visited).length) {
        mount([p]);
        return;
      }
      requestAnimationFrame(() => setTimeout(() => mount([p])));
    },
  );
  // On a phone, Chat beside the page at rest mounts once the browser is idle (Safari, lacking an idle
  // callback, waits a moment instead), so a swipe uncovers it already built; the galleries mount fast
  // enough on their own, and Dream records a visit as it mounts.
  createEffect(
    () => (desktop() ? undefined : (rest() ?? page())),
    (p) => {
      if (!p) return;
      const i = untrack(pages).indexOf(p);
      if (![pages()[i - 1], pages()[i + 1]].includes("chat")) return;
      const run = () => mount(["chat"]);
      if (!("requestIdleCallback" in window)) {
        const timer = setTimeout(run, 1500);
        return () => clearTimeout(timer);
      }
      const idle = requestIdleCallback(run, { timeout: 3000 });
      return () => cancelIdleCallback(idle);
    },
  );
  createEffect(page, (p) => {
    const glide = !first;
    first = false;
    if (untrack(pages)[Math.round(el.scrollLeft / el.clientWidth)] === p) return;
    if (glide && indicator)
      indicator.style.transition = "transform var(--duration-sheet) var(--ease-out)";
    jump(p);
  });
  onSettled(() => {
    if (indicator) indicator.ontransitionend = () => (indicator!.style.transition = "");
    // Only a swipe (a touch or a sideways wheel) turns the page; any other scroll of the pager,
    // such as an element brought into view, settles back on the page shown.
    let touching = false,
      swiping = false;
    const resting = () => {
      const at = el.scrollLeft / el.clientWidth;
      return Math.abs(at - Math.round(at)) < 0.01;
    };
    const onTouch = (e: TouchEvent) => {
      touching = e.touches.length > 0;
      if (touching) swiping = true;
      // A swipe already at rest as the finger lifts brings no further scroll to settle it.
      else onScroll();
    };
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) swiping = true;
    };
    let frame = 0;
    const onScroll = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        const at = el.scrollLeft / el.clientWidth;
        if (indicator)
          indicator.style.transform = `translateX(${Math.min(pages().length - 1, Math.max(0, at)) * 100}%)`;
        if (!resting()) {
          // A swipe mounts the page it uncovers as it starts, so the page is there before it lands;
          // Dream records a visit as it mounts, so it waits for its own.
          if (swiping)
            mount(
              [pages()[Math.floor(at)], pages()[Math.ceil(at)]].filter(
                (n): n is Page => !!n && n !== "dream",
              ),
            );
          return;
        }
        const here = pages()[Math.round(at)];
        setRest(here);
        if (!swiping) {
          if (here !== page()) jump(page());
          return;
        }
        if (touching) return;
        swiping = false;
        // A swipe updates the route once the pager comes to rest, so neither the route change nor
        // what it brings lands mid-swipe. It adds no history entry; page sub-routes such as
        // /chat/:id count, but an open viewer stays put. Chat opens the chat it shows rather than its list.
        if (
          here &&
          here !== page() &&
          isPage(location.pathname.split("/")[1]) &&
          !/^\/(images|videos)\//.test(location.pathname)
        )
          navigate(here === "chat" ? `/chat/${shown() ?? "new"}` : `/${here}`, {
            replace: true,
            scroll: false,
          });
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("touchstart", onTouch, { passive: true });
    el.addEventListener("touchend", onTouch, { passive: true });
    el.addEventListener("touchcancel", onTouch, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    // Only a width change re-seats the pager; the toolbar or keyboard changing its height mid-swipe must not.
    let width = el.clientWidth;
    const resize = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      jump(page());
      onScroll();
    });
    resize.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      resize.disconnect();
    };
  });
  return (
    <div
      ref={el}
      class="relative flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] md:overflow-x-hidden"
      style={{ "overflow-x": held() ? "hidden" : undefined }}
    >
      <For each={pages()}>
        {(s) => (
          <section
            aria-label={TABS[s].label}
            class="h-full w-full shrink-0 snap-start snap-always"
            inert={s !== current()}
          >
            <Show when={visited().includes(s)}>
              <Loading fallback={<LoadingState label={`Loading ${TABS[s].label}`} />}>
                <Guard what={TABS[s].label} class="h-full justify-center">
                  <Dynamic component={VIEWS[s]} />
                  <Show when={s === "chat" || s === "dream"}>
                    <Warm />
                  </Show>
                </Guard>
              </Loading>
            </Show>
          </section>
        )}
      </For>
    </div>
  );
}
