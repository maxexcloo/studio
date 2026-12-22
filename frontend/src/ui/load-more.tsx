import { createEffect, createSignal } from "solid-js";

/**
 * Loads a list's next page as its end comes near: a marker after the last row, watched afresh once
 * `loaded` changes, as a short page can leave it in view.
 */
export function LoadMore(props: { loaded: number; busy: boolean; onMore: () => void }) {
  const [marker, setMarker] = createSignal<HTMLElement | undefined>(undefined, {
    ownedWrite: true,
  });
  createEffect(
    () => [marker(), props.loaded] as const,
    ([el]) => {
      if (!el) return;
      // A phone scrolls the list with the window rather than in its pane.
      const pane = el.closest<HTMLElement>(".pane");
      const watch = new IntersectionObserver(
        ([e]) => e?.isIntersecting && !props.busy && props.onMore(),
        {
          root: pane && pane.scrollHeight > pane.clientHeight ? pane : null,
          rootMargin: "800px 0px",
        },
      );
      watch.observe(el);
      return () => watch.disconnect();
    },
  );
  return <div ref={setMarker} aria-hidden="true" />;
}
