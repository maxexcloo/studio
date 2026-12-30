import { createEffect, createSignal, Show } from "solid-js";

import { desktop } from "../../lib/screen/viewport";
import { Button } from "../buttons/button";
import { Spinner } from "../marks/empty";

/** A listing read page by page. */
export type Pages = {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  fetchNextPage: () => unknown;
};

/**
 * The end of a listing: the next page loads as it nears the view, with a spinner in reserved space
 * while it does, Search More once automatic empty-page fetches pause, or Try Again once it failed.
 */
export function More(props: {
  query: Pages;
  /** Stops automatic fetches after repeated empty pages so the user chooses whether to keep scanning. */
  paused?: boolean;
  /** Names the wait, where the pages read are searched for the few that match. */
  searching?: boolean;
  /** Reads on wherever the end is, for a search whose few matches may be taller than the view. */
  ahead?: boolean;
  /** Shows no spinner, where the wait is already said in the listing's place. */
  quiet?: boolean;
  /** How far it has read, beside Search More. */
  note?: string;
  /** What scrolls the listing, where that isn't the page's pane. */
  root?: () => Element | null;
}) {
  // A signal, as a cached listing can have a next page before the end mounts.
  const [end, setEnd] = createSignal<HTMLDivElement | null>(null);
  // Watching afresh after each page loads catches an end still in view.
  createEffect(
    () =>
      [
        end(),
        props.query.hasNextPage &&
          !props.paused &&
          !props.query.isFetchingNextPage &&
          !props.query.isFetchNextPageError,
        props.ahead,
      ] as const,
    ([el, ready, ahead]) => {
      if (!el || !ready) return;
      if (ahead) return void props.query.fetchNextPage();
      const watch = new IntersectionObserver(
        ([e]) => e?.isIntersecting && void props.query.fetchNextPage(),
        {
          // A phone scrolls it with the window.
          root: props.root ? props.root() : desktop() ? el.closest(".pane") : null,
          rootMargin: "900px",
        },
      );
      watch.observe(el);
      return () => watch.disconnect();
    },
  );
  return (
    <Show when={props.query.hasNextPage}>
      <div ref={(el) => setEnd(el)} class="flex h-16 items-center justify-center gap-2">
        <Show
          when={props.query.isFetchNextPageError}
          fallback={
            <Show
              when={props.query.isFetchingNextPage}
              fallback={
                <Show when={props.paused}>
                  <Button variant="secondary" onClick={() => void props.query.fetchNextPage()}>
                    Search More
                  </Button>
                  <Show when={props.note}>
                    <span class="text-sm text-muted tabular-nums">{props.note}</span>
                  </Show>
                </Show>
              }
            >
              <Show when={!props.quiet}>
                <Spinner />
                <Show when={props.searching}>
                  <span class="text-sm text-muted">Searching</span>
                </Show>
              </Show>
            </Show>
          }
        >
          <Button variant="secondary" onClick={() => void props.query.fetchNextPage()}>
            Try Again
          </Button>
        </Show>
      </div>
    </Show>
  );
}
