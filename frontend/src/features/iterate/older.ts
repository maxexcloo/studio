import { createEffect } from "solid-js";

/** A trail's steps as they are read, a page at a time. */
type Steps = {
  isSuccess: boolean;
  data?: { pages: { nextCursor?: string }[] };
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => unknown;
};

/**
 * Loads older steps as `top`, the start of the trail, comes near in `root`. It watches anew for each
 * place there is more to read from, as a short trail, or one opened after another, can leave its start in view.
 */
export function loadOlder(list: Steps, top: () => Element, root: () => Element) {
  createEffect(
    () => (list.isSuccess ? list.data?.pages.at(-1)?.nextCursor : undefined),
    (more) => {
      if (!more) return;
      const near = new IntersectionObserver(
        ([e]) =>
          e?.isIntersecting &&
          list.hasNextPage &&
          !list.isFetchingNextPage &&
          void list.fetchNextPage(),
        { root: root(), rootMargin: "800px 0px 0px 0px" },
      );
      near.observe(top());
      return () => near.disconnect();
    },
  );
}
