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

import { refetchVisible, setQueryVisibility, type SetFilter } from "../../data/core";
import { afterPaint } from "../../lib/after-paint";
import { returning } from "../../lib/back";
import { desktop, touchOnly } from "../../lib/viewport";
import { queryClient } from "../../queries/client";
import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Gallery } from "../gallery/gallery";
import { galleryPage, type Kind } from "../gallery/state";
import { pageSwipe } from "./page-swipe";
import { front, page, TABS, usePages, type Page } from "./pages";
import { screens } from "./preload";
import { ahead, warm, warmPages, whenStill } from "./warm";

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
const DREAM_HIDDEN_KEYS = new Set(["cards", "projects", "state", "past", "like-rates"]);

export function PageStack() {
  const pages = usePages();
  const location = useLocation();
  const navigate = useNavigate();
  const [visited, setVisited] = createSignal<Page[]>([]);
  // Defer SSE-triggered refetches for hidden PageStack tabs until the user switches back to them.
  setQueryVisibility((query) => {
    const [head, second, third] = query.queryKey;
    const shown = untrack(page);
    if (head === "gallery-timeline" || head === "gallery-facets" || head === "gallery-counts") {
      const kind =
        typeof second === "string" ? second : (second as { kind?: string } | undefined)?.kind;
      if (kind === "image" || kind === "video" || kind === "audio")
        return shown === galleryPage(kind as Kind);
    }
    if (head === "plugin" && second === "dream" && DREAM_HIDDEN_KEYS.has(String(third))) {
      const path = untrack(() => location.pathname);
      return (
        shown === "dream" ||
        path.startsWith("/dream-settings") ||
        path.startsWith("/settings/dream")
      );
    }
    if (head === "sets" && second === "all" && third && typeof third === "object") {
      const filter = third as SetFilter;
      if (filter["origin-ref-prefix"] === "trail:") return shown === "iterate";
      if (filter.origin === "chat") return shown === "chat";
    }
    return true;
  });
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
  const built = (p: Page) => untrack(() => visited().includes(p) || ahead().includes(p));
  const mount = (p: Page) => {
    if (built(p)) return;
    setVisited((v) => [...v, p]);
    flush();
  };
  let swipe: ReturnType<typeof pageSwipe> | undefined;
  // The pages either side, one at a time: a page built already is only drawn, so it follows the next
  // paint and a swipe straight after a landing finds it; building one waits until the reader is still.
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
        cancel = (touchOnly && built(p) ? afterPaint : whenStill)(() => {
          if (!touchOnly) mount(p);
          // A touch screen draws it beside the shown page too; asked again while the pages move.
          else if (!swipe!.ready(p)) return next([p, ...rest]);
          next(rest);
        });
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
        )}
      </For>
    </div>
  );
}
