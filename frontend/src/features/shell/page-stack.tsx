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

import { Guard } from "../../app/pages/guard";
import { front, page, TABS, usePages, type Page } from "../../app/pages/pages";
import { refetchVisible, setQueryVisibility } from "../../data/cache/lists";
import { returning } from "../../lib/history/back";
import { InPage } from "../../lib/keys/shortcuts";
import { afterPaint } from "../../lib/screen/after-paint";
import { desktop, touchOnly } from "../../lib/screen/viewport";
import { queryClient } from "../../queries/client/client";
import { LoadingState } from "../../ui/marks/empty";
import { pageSwipe } from "./page-swipe";
import { screens } from "./preload";
import { readBy } from "./shown-queries";
import { warmPages } from "./warm";

const VIEWS: Record<Page, Component> = {
  chat: screens.chat,
  iterate: screens.iterate,
  images: () => <screens.gallery kind="image" onShown={warmPages} />,
  videos: () => <screens.gallery kind="video" onShown={warmPages} />,
  audio: () => <screens.gallery kind="audio" onShown={warmPages} />,
  dream: screens.dream,
};

/** Warms the other screens once the page it sits in has shown; a gallery waits for its first thumbnail instead. */
function Warm() {
  onSettled(warmPages);
  return null;
}

/**
 * The header's pages stacked in one place, the shown one on top. Each mounts on its first visit, or
 * as a swipe first draws it in, and stays, kept but not rendered while hidden, so it returns where
 * it was.
 */
export function PageStack() {
  const pages = usePages();
  const location = useLocation();
  const navigate = useNavigate();
  const [visited, setVisited] = createSignal<Page[]>([]);
  // Defer SSE-triggered refetches for hidden PageStack tabs until the user switches back to them.
  setQueryVisibility((query) => untrack(() => readBy(query.queryKey, page(), location.pathname)));
  createEffect(
    () => [page(), location.pathname] as const,
    () => refetchVisible(queryClient),
  );
  const covered = () =>
    /^\/(settings|administration|dream-settings|library)(\/|$)/.test(location.pathname);
  // Settings, Dream's lists and Administration cover the whole of a phone, so a link straight to one
  // mounts no page beneath it there; on desktop the page shows around the dialog, which draws first.
  createEffect(
    () => [covered() && !desktop() ? undefined : page(), covered()] as const,
    ([p, under]) => {
      if (!p || untrack(visited).includes(p)) return;
      const visit = () => setVisited((v) => (v.includes(p) ? v : [...v, p]));
      // The first page mounts at once; a later one mounts after the next paint, so a tap's tab and
      // indicator respond within a frame rather than waiting for the page to build; one gone back to
      // is there in the first frame.
      if ((!untrack(visited).length && !under) || returning()) visit();
      else afterPaint(visit);
    },
  );
  const built = (p: Page) => untrack(() => visited().includes(p));
  const mount = (p: Page) => {
    if (built(p)) return;
    setVisited((v) => [...v, p]);
    flush();
  };
  let swipe: ReturnType<typeof pageSwipe> | undefined;
  // On a touch screen, the pages either side visited before are drawn beside the shown one after the
  // next paint, one at a time, so a swipe straight after a landing finds them.
  createEffect(
    (): Page[] => {
      if (!touchOnly || !visited().includes(page())) return [];
      const at = pages().indexOf(page());
      return [pages()[at + 1], pages()[at - 1]].filter((p): p is Page => !!p && built(p));
    },
    (near) => {
      let cancel = () => {};
      const next = ([p, ...rest]: Page[]) => {
        if (!p) return;
        // Asked again while the pages move.
        cancel = afterPaint(() => next(swipe!.ready(p) ? rest : [p, ...rest]));
      };
      next(near);
      return () => cancel();
    },
  );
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
        {(s) => (
          <section
            // Covered, it hides at once: the dialog hides what's beneath only once it has loaded.
            aria-hidden={`${s !== page() || covered()}`}
            // What styles and finds the shown page, as Kobalte's dialogs set aria-hidden too.
            data-hidden={s !== page() ? "" : undefined}
            data-front={s === front() ? "" : undefined}
            aria-label={TABS[s].label}
            class={[
              "page-view absolute inset-0 flex flex-col",
              // Hidden pages skip style, layout and paint and can't be focused or found, but for those
              // a swipe draws beside the shown one (`data-peek`). Not `inert`, which restyles the
              // whole page each time it changes.
              { "invisible [content-visibility:hidden] [overflow-anchor:none]": s !== page() },
            ]}
          >
            <Show when={visited().includes(s)}>
              <Loading fallback={<LoadingState label={`Loading ${TABS[s].label}`} />}>
                <Guard what={TABS[s].label} class="h-full justify-center">
                  <InPage value={true}>
                    <Dynamic component={VIEWS[s]} />
                  </InPage>
                  <Show when={s === "chat" || s === "dream" || s === "iterate"}>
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
