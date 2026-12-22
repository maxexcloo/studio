import { createEffect, createSignal, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { Button } from "../../ui/button";
import { Empty, LoadingState, Spinner } from "../../ui/empty";

const warmed = new Set<string>();
/** Loads thumbnails ahead of the tiles that show them, each once, so scrolling lands on pictures. */
export function warm(thumbnails: (string | undefined)[]) {
  for (const src of thumbnails) {
    if (!src || warmed.has(src)) continue;
    warmed.add(src);
    new Image().src = src;
  }
}

/** A source still loading, or the line and Try Again once it failed, such as Redlib answering 502. */
export function Pending(props: {
  what: string;
  query: { isError: boolean; refetch: () => unknown };
}) {
  return (
    <Show when={props.query.isError} fallback={<LoadingState label={`Loading ${props.what}`} />}>
      <Empty
        action={
          <Button variant="secondary" onClick={() => void props.query.refetch()}>
            Try Again
          </Button>
        }
      >
        {`Couldn't load ${props.what}.`}
      </Empty>
    </Show>
  );
}

/**
 * The end of a listing: the next page loads as it nears the view, with a spinner in reserved space
 * while it does, Search More once automatic empty-page fetches pause, or Try Again once it failed.
 */
export function More(props: {
  query: {
    hasNextPage: boolean;
    isFetchingNextPage: boolean;
    isFetchNextPageError: boolean;
    fetchNextPage: () => unknown;
  };
  /** Stops automatic fetches after repeated empty pages so the user chooses whether to keep scanning. */
  paused?: boolean;
}) {
  // A signal, as a cached listing can have a next page before the end mounts.
  const [end, setEnd] = createSignal<HTMLDivElement | null>(null, { ownedWrite: true });
  // Watching afresh after each page loads catches an end still in view.
  createEffect(
    () =>
      [
        end(),
        props.query.hasNextPage &&
          !props.paused &&
          !props.query.isFetchingNextPage &&
          !props.query.isFetchNextPageError,
      ] as const,
    ([el, ready]) => {
      if (!el || !ready) return;
      const watch = new IntersectionObserver(
        ([e]) => e?.isIntersecting && void props.query.fetchNextPage(),
        {
          // A phone scrolls it with the window.
          root: desktop() ? el.closest("[data-browse-scroller]") : null,
          rootMargin: "900px",
        },
      );
      watch.observe(el);
      return () => watch.disconnect();
    },
  );
  return (
    <Show when={props.query.hasNextPage}>
      <div ref={(el) => setEnd(el)} class="flex h-16 items-center justify-center">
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
                </Show>
              }
            >
              <Spinner />
            </Show>
          }
        >
          <Button variant="tertiary" onClick={() => void props.query.fetchNextPage()}>
            Try Again
          </Button>
        </Show>
      </div>
    </Show>
  );
}
