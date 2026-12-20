import { createEffect, onSettled } from "solid-js";

import { leave, pushEntry } from "../../lib/back";
import { documentScroller } from "../../lib/document-scroll";
import { onScrollFrame } from "../../lib/scroll-frame";
import { installedIos } from "../../lib/viewport";
import { setTransient, transient, type Kind } from "./state";

const narrowedWithEntry = (kind: Kind) => {
  const t = transient(kind);
  return !!(t.set || t.ids || t.thread || t.jump);
};

/**
 * Narrowing (a run, a date jump, a thread) takes a history entry, so Back leaves it instead of the
 * page; removing its chip takes the entry back. The installed iOS app keeps a single entry, so
 * there it takes none.
 */
export function useNarrowHistory(kind: () => Kind) {
  createEffect(
    () => narrowedWithEntry(kind()),
    (on, was) => {
      if (installedIos) return;
      if (on && !was) pushEntry({ narrow: true });
      else if (!on && was) leave(() => {}, "narrow");
    },
  );
  onSettled(() => {
    const popped = () => {
      if (!history.state?.narrow && narrowedWithEntry(kind())) setTransient(kind(), {});
    };
    window.addEventListener("popstate", popped);
    return () => window.removeEventListener("popstate", popped);
  });
}

/** Where each list was left, so coming back to a view (or a run's chip removed) returns to the same place. */
export function useScrollMemory(scroller: () => HTMLElement | undefined, key: () => string) {
  const places = new Map<string, number>();
  let top = 0;
  createEffect(scroller, (el, was) => {
    if (!el) return;
    // Back on the window after a tab or a layer, two frames on, so it outlasts the window's own
    // restore; its own pane, hidden then, isn't scrolled, as that would lay out the page now showing.
    if (was && top && el === documentScroller())
      requestAnimationFrame(() => requestAnimationFrame(() => el.scrollTo({ top })));
    return onScrollFrame(el, (t) => (top = t));
  });
  createEffect(key, (next, prev) => {
    // The first list opens at its top already; scrolling there late would undo a scroll made meanwhile.
    if (prev === undefined) return;
    places.set(prev, top);
    // Two frames: the new list's rows have to lay out before the place can hold.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => scroller()?.scrollTo({ top: places.get(next) ?? 0 })),
    );
  });
}
