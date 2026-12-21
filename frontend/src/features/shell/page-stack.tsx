import { useLocation, useNavigate } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import {
  createEffect,
  createSignal,
  flush,
  For,
  Loading,
  onSettled,
  Show,
  untrack,
  type Component,
} from "solid-js";

import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Gallery } from "../gallery/gallery";
import { pageSwipe } from "./page-swipe";
import { page, TABS, usePages, type Page } from "./pages";
import { screens } from "./preload";
import { ahead, warm, warmPages, whenIdle } from "./warm";

const VIEWS: Record<Page, Component> = {
  chat: screens.chat,
  iterate: screens.iterate,
  images: () => <Gallery kind="image" />,
  videos: () => <Gallery kind="video" />,
  audio: () => <Gallery kind="audio" />,
  dream: screens.dream,
};

/** Warms the other screens once the page it sits in has shown; a gallery waits for its first thumbnail instead. */
function Warm() {
  onSettled(warmPages);
  return null;
}

/**
 * The header's pages stacked in one place, the shown one on top. Each mounts on its first visit
 * (Dream, Chat and Iterate sooner, once the app has warmed, so their tabs open at once, as do the pages
 * either side of the shown one, so a swipe finds them drawn) and stays, kept but not rendered while
 * hidden, so it returns where it was.
 */
export function PageStack() {
  const pages = usePages();
  const location = useLocation();
  const navigate = useNavigate();
  const [visited, setVisited] = createSignal<Page[]>([]);
  // Settings and Library cover the pages, so a link straight to one mounts no page beneath it.
  createEffect(
    () => (/^\/(settings|library)(\/|$)/.test(location.pathname) ? undefined : page()),
    (p) => {
      if (!p || untrack(visited).includes(p)) return;
      const visit = () => setVisited((v) => (v.includes(p) ? v : [...v, p]));
      // The first page mounts at once; a later one mounts after the next paint, so a tap's tab and
      // indicator respond within a frame rather than waiting for the page to build.
      if (!untrack(visited).length) visit();
      else requestAnimationFrame(() => setTimeout(visit));
    },
  );
  const mount = (p: Page) => {
    if (untrack(() => visited().includes(p) || ahead().includes(p))) return;
    setVisited((v) => [...v, p]);
    flush();
  };
  // The pages either side, one an idle moment.
  createEffect(
    () => {
      const near: Page[] = [];
      if (!warm() || !visited().includes(page())) return near;
      const at = pages().indexOf(page());
      for (const p of [pages()[at + 1], pages()[at - 1]]) if (p) near.push(p);
      return near;
    },
    (near) => {
      let cancel = () => {};
      const next = ([p, ...rest]: Page[]) => {
        if (!p) return;
        cancel = whenIdle(() => {
          mount(p);
          next(rest);
        });
      };
      next(near);
      return () => cancel();
    },
  );
  let swipe: ReturnType<typeof pageSwipe> | undefined;
  createEffect(page, (_, was) => swipe?.changed(was));
  return (
    <div
      ref={(el) => {
        swipe = pageSwipe(el, pages, {
          mount,
          open: (path) => navigate(path, { scroll: false }),
        });
      }}
      // Clips sideways, which unlike hiding makes no scroller, and leaves sideways touches to the swipe.
      class="page-stack relative min-h-0 flex-1 touch-pan-y overflow-x-clip"
    >
      <For each={pages()}>
        {(s, i) => {
          const near = () => Math.abs(i() - pages().indexOf(page())) <= 1;
          return (
            <section
              aria-label={TABS[s].label}
              class={[
                "page-view absolute inset-0 flex flex-col",
                // Immediate neighbours keep their painted layers warm so swiping into them does not
                // flash blank; further pages skip layout and paint until reached.
                {
                  "invisible [overflow-anchor:none]": s !== page(),
                  "[content-visibility:hidden]": !near(),
                },
              ]}
              inert={s !== page()}
            >
              <Show when={visited().includes(s) || ahead().includes(s)}>
                <Loading fallback={<LoadingState label={`Loading ${TABS[s].label}`} />}>
                  <Guard what={TABS[s].label} class="h-full justify-center">
                    <Dynamic component={VIEWS[s]} />
                    <Show when={s === "chat" || s === "dream" || s === "iterate"}>
                      <Warm />
                    </Show>
                  </Guard>
                </Loading>
              </Show>
            </section>
          );
        }}
      </For>
    </div>
  );
}
