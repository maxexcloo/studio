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

import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Gallery } from "../gallery/gallery";
import { pageSwipe } from "./page-swipe";
import { page, TABS, usePages, type Page } from "./pages";
import { screens } from "./preload";
import { ahead, warmPages } from "./warm";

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
 * (Dream, Chat and Iterate sooner, once the app has warmed, so their tabs open at once) and stays, kept but not
 * rendered while hidden, so it returns where it was.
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
      const mount = () => setVisited((v) => [...v, p]);
      // The first page mounts at once; a later one mounts after the next paint, so a tap's tab and
      // indicator respond within a frame rather than waiting for the page to build.
      if (!untrack(visited).length) mount();
      else requestAnimationFrame(() => setTimeout(mount));
    },
  );
  let swipe: ReturnType<typeof pageSwipe> | undefined;
  // The swiped-to page has taken its place, or a tab has opened another mid-swipe.
  createEffect(page, () => swipe?.clear());
  return (
    <div
      ref={(el) => {
        swipe = pageSwipe(el, pages, (path) => navigate(path, { scroll: false }));
      }}
      // Clips sideways, which unlike hiding makes no scroller, and leaves sideways touches to the swipe.
      class="page-stack relative min-h-0 flex-1 touch-pan-y overflow-x-clip"
    >
      <For each={pages()}>
        {(s) => (
          <section
            aria-label={TABS[s].label}
            class={[
              "page-view absolute inset-0",
              { "invisible [content-visibility:hidden]": s !== page() },
            ]}
            inert={s !== page()}
          >
            <Show when={visited().includes(s) || ahead().includes(s)}>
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
