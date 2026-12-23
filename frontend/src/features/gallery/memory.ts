import { createEffect, onSettled } from "solid-js";

import { leave, pushEntry, skipEntry } from "../../lib/back";
import { documentScroller, programmaticScroll } from "../../lib/document-scroll";
import { onScrollFrame } from "../../lib/scroll-frame";
import { desktop, ios } from "../../lib/viewport";
import {
  choose,
  floors,
  narrowedWithEntry,
  riding,
  setTransient,
  transient,
  type Kind,
} from "./state";

const depth = (): number => history.state?._depth ?? 0;

/**
 * Narrowing (a run, a date jump, a thread, Similar) made on the gallery takes a history entry, so
 * Back leaves it instead of the page, for the view a run was opened from; removing its chip takes
 * the entry back. Narrowing that arrives with a navigation shares that entry instead. Stepping
 * back past either drops the narrowing. iOS keeps a single entry, so there it takes none.
 * On desktop, a step forward onto the entry of a narrowing since removed steps straight back.
 */
export function useNarrowHistory(kind: () => Kind) {
  createEffect(
    () => narrowedWithEntry(kind()),
    (on, was) => {
      if (ios) return;
      if (on && !was) {
        if (riding.delete(kind())) return;
        floors[kind()] = depth() + 1;
        pushEntry({ narrow: kind(), _depth: floors[kind()] });
      } else if (!on && was) {
        delete floors[kind()];
        leave(() => {}, "narrow");
      }
    },
  );
  onSettled(() => {
    const popped = () => {
      const narrow = history.state?.narrow;
      if (narrowedWithEntry(kind()) && depth() < (floors[kind()] ?? 0)) {
        const from = transient(kind()).set?.from ?? transient(kind()).thread?.from;
        setTransient(kind(), {});
        if (from) choose(kind(), { view: from });
      } else if (desktop() && narrow === kind() && !narrowedWithEntry(kind())) skipEntry();
    };
    window.addEventListener("popstate", popped);
    return () => window.removeEventListener("popstate", popped);
  });
}

/**
 * Where each list was left, so coming back to a view (or a run's chip removed) returns to the same
 * place. A list that `lands` itself, as a date jump does, is left where it lands.
 */
export function useScrollMemory(
  scroller: () => HTMLElement | undefined,
  key: () => string,
  lands: () => boolean,
) {
  const places = new Map<string, number>();
  let top = 0;
  createEffect(scroller, (el, was) => {
    if (!el) return;
    let f1 = 0,
      f2 = 0;
    // Back on the window after a tab or a layer, two frames on, so it outlasts the window's own
    // restore; its own pane, hidden then, isn't scrolled, as that would lay out the page now showing.
    const saved = top;
    if (was && saved && el === documentScroller())
      f1 = requestAnimationFrame(() => {
        f2 = requestAnimationFrame(() => {
          if (scroller() === el) el.scrollTo({ top: saved });
        });
      });
    const stop = onScrollFrame(el, (t) => {
      if (el === documentScroller() && programmaticScroll()) return;
      top = t;
    });
    return () => {
      cancelAnimationFrame(f1);
      cancelAnimationFrame(f2);
      stop();
    };
  });
  createEffect(key, (next, prev) => {
    // The first list opens at its top already; scrolling there late would undo a scroll made meanwhile.
    if (prev === undefined) return;
    places.set(prev, top);
    if (lands()) return;
    const target = places.get(next) ?? 0;
    let f1 = 0,
      f2 = 0;
    // Two frames: the new list's rows have to lay out before the place can hold.
    f1 = requestAnimationFrame(() => {
      f2 = requestAnimationFrame(() => scroller()?.scrollTo({ top: target }));
    });
    return () => {
      cancelAnimationFrame(f1);
      cancelAnimationFrame(f2);
    };
  });
}
