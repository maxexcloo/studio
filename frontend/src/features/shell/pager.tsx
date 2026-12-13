import { useLocation, useNavigate } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import {
  createEffect,
  createSignal,
  For,
  lazy,
  Loading,
  onSettled,
  Show,
  untrack,
  type Component,
} from "solid-js";

import { desktop } from "../../lib/viewport";
import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Gallery } from "../gallery/gallery";
import { holdsSwipes, isPage, page, TABS, usePages, type Page } from "./pages";

const VIEWS: Record<Page, Component> = {
  chat: lazy(() => import("../chat/chat")),
  images: () => <Gallery kind="image" />,
  videos: () => <Gallery kind="video" />,
  dream: lazy(() => import("../dream/dream")),
};

/** The tab indicator, moved by the pager's scroll position rather than by the selected tab. */
export let indicator: HTMLSpanElement | undefined;
export const setIndicator = (el: HTMLSpanElement) => (indicator = el);

/**
 * Pages side by side in a CSS scroll-snap pager; each keeps its own scroll and mounts on first
 * visit. Only a swipe animates the pager; a tab switches at once and the indicator springs there.
 */
export function Pager() {
  const pages = usePages();
  const navigate = useNavigate();
  const location = useLocation();
  const [visited, setVisited] = createSignal<Page[]>([]);
  const [seen, setSeen] = createSignal<Page>();
  // Desktop never swipes, so a stray scroll (a jump while hidden) must not make the shown page inert.
  const current = () => (desktop() ? page() : (seen() ?? page()));
  // The page the pager last came to rest on: a page that holds swipes stops the pager only once
  // it has settled there, so a swipe onto it still lands.
  const [rest, setRest] = createSignal<Page>();
  const held = () => holdsSwipes(rest() ?? page());
  let el!: HTMLDivElement;
  const jump = (p: Page) =>
    el.scrollTo({ left: untrack(pages).indexOf(p) * el.clientWidth, behavior: "instant" });
  // Pages appearing or going (a plugin off) move every page's offset.
  createEffect(
    () => pages().length,
    () => void requestAnimationFrame(() => jump(page())),
  );
  let first = true;
  // Settings and Library cover the pager, so a link straight to one mounts no page beneath it.
  createEffect(
    () => (/^\/(settings|library)(\/|$)/.test(location.pathname) ? undefined : page()),
    (p) => {
      if (p) setVisited((v) => (v.includes(p) ? v : [...v, p]));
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
    let frame = 0;
    const onScroll = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        const at = el.scrollLeft / el.clientWidth;
        if (indicator)
          indicator.style.transform = `translateX(${Math.min(pages().length - 1, Math.max(0, at)) * 100}%)`;
        // Swiping past halfway updates the route, without a history entry, so the switcher follows;
        // page sub-routes such as /dream/projects count, but an open viewer stays put.
        const here = pages()[Math.round(at)];
        setSeen(here);
        if (Math.abs(at - Math.round(at)) < 0.01) setRest(here);
        if (
          here &&
          here !== page() &&
          isPage(location.pathname.split("/")[1]) &&
          !/^\/(images|videos)\//.test(location.pathname)
        )
          navigate(`/${here}`, { replace: true, scroll: false });
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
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
                </Guard>
              </Loading>
            </Show>
          </section>
        )}
      </For>
    </div>
  );
}
