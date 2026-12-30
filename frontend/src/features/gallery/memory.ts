import { createEffect, onSettled } from "solid-js";

import {
  choose,
  floors,
  narrowedWithEntry,
  riding,
  unnarrow,
  transient,
  type Kind,
} from "../../app/gallery/gallery-state";
import { leave, pushEntry, skipEntry } from "../../lib/history/back";
import { desktop, ios } from "../../lib/screen/viewport";
import { documentScroller, programmaticScroll } from "../../lib/scroll/document-scroll";
import { onScrollFrame } from "../../lib/scroll/scroll-frame";

const depth = (): number => history.state?._depth ?? 0;

/**
 * Narrowing (a run, a thread, Similar) made on the gallery takes a history entry, so Back leaves it
 * instead of the page, for the view a run was opened from; removing its chip takes the entry back.
 * A Review narrowed over a narrowing takes another, so Back returns to that one.
 * Narrowing that arrives with a navigation shares that entry instead. Stepping back past either
 * drops the narrowing. iOS keeps a single entry, so there it takes none.
 * On desktop, a step forward onto the entry of a narrowing since removed steps straight back.
 */
export function useNarrowHistory(kind: () => Kind) {
  createEffect(
    () => transient(kind()).review ?? narrowedWithEntry(kind()),
    (on, was) => {
      if (ios) return;
      if (on && on !== was && (on !== true || !was)) {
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
        unnarrow(kind());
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
  createEffect(scroller, (el) => {
    if (!el) return;
    return onScrollFrame(el, (t) => {
      if ((el === documentScroller() && programmaticScroll()) || lands()) return;
      top = t;
    });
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
