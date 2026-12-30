import { createEffect, type Accessor } from "solid-js";

import { goingTop } from "../../../lib/gestures/taps";
import { moveBy, offsetOf } from "../../../lib/scroll/document-scroll";
import { onScrollFrame } from "../../../lib/scroll/scroll-frame";
import { BAND, type Layout } from "./layout";

/** A tile and how far down the view its top is. */
export type Place = { id: number; top: number };

/**
 * Holds the grid's place as results arrive or leave above the view: the view moves by as much as
 * the first tile in it moved, in the same frame, or before it shows again for those that came while
 * its page was hidden. Appended pages move nothing, so a fling keeps going. A date jump lands on its
 * day once that is laid out, even if newer items arrived with it, and holds its place even at the
 * top. A grid come back to by a reload first shows with `back` where it was. Returns `pin`, which
 * keeps an item's tile where it is through the next change, and `place`, the tile it holds.
 */
export function createHeldPlace(
  scroller: Accessor<HTMLElement>,
  margin: Accessor<number>,
  jump: Accessor<string | undefined>,
  built: Accessor<Layout>,
  shown: Accessor<boolean>,
  back?: Place,
) {
  let anchor: { key: number; top: number } | undefined;
  let recorded = 0,
    laid: Layout | undefined,
    landed: string | undefined;
  const remember = (scrolled: number, layout = built()) => {
    recorded = scrolled;
    const top = Math.max(0, scrolled - margin()),
      at = Math.floor(top / BAND),
      held = anchor && layout.tops.get(anchor.key);
    // The tile it holds stays the one while in view: a newer result above it moves on its own as
    // more arrive, and taking that one up would carry the view along with it.
    if (scrolled > 0 && held !== undefined && held >= top && held < top + innerHeight) {
      anchor = { key: anchor!.key, top: held };
      return;
    }
    let first: { key: number; top: number } | undefined;
    for (const row of layout.rows.slice(Math.max(0, at - 1), at + 2))
      for (const t of row.tiles) {
        const y = row.top + t.box.top;
        if (y >= top && (!first || y < first.top)) first = { key: t.cell.item.id, top: y };
      }
    anchor = first && (scrolled > 0 || jump()) ? first : undefined;
  };
  createEffect(built, (next) => {
    // A scroll whose frame hasn't run yet is read against the layout it was made in.
    const scrolled = offsetOf(scroller());
    if (laid && scrolled !== recorded) remember(scrolled, laid);
    laid = next;
    const day = jump(),
      at = day === undefined ? undefined : next.days.get(day);
    if (day !== landed && at !== undefined) {
      scroller().scrollTop = at;
      remember(scroller().scrollTop, next);
      landed = day;
      return;
    }
    if (day === undefined && landed !== undefined) {
      // Newer items may have moved the view on since the jump ended; the list after it opens at its top.
      landed = undefined;
      anchor = undefined;
      scroller().scrollTop = 0;
      remember(0, next);
      return;
    }
    const a = anchor;
    const y = a && next.tops.get(a.key);
    // With the tile it held gone, as from a new list, it holds the first one in view from here on.
    if (!a || y === undefined) {
      remember(scrolled, next);
      return;
    }
    if (y === a.top) return;
    anchor = { key: a.key, top: y };
    if (goingTop(scroller())) return;
    moveBy(scroller(), y - a.top);
    recorded = offsetOf(scroller());
  });
  createEffect(
    () => (back && shown() ? built() : undefined),
    (next) => {
      if (!back || !next?.rows.length) return;
      const { id, top } = back;
      back = undefined;
      const y = next.tops.get(id);
      if (y === undefined) return;
      moveBy(scroller(), y + margin() - top - offsetOf(scroller()));
      remember(offsetOf(scroller()), next);
    },
  );
  createEffect(scroller, (el) => onScrollFrame(el, remember));
  return {
    pin: (id: number) => {
      const top = built().tops.get(id);
      if (top !== undefined) anchor = { key: id, top };
    },
    place: (): Place | undefined => {
      // A page can be left before its last scroll's frame has run.
      const scrolled = offsetOf(scroller());
      if (scrolled !== recorded) remember(scrolled);
      return anchor && { id: anchor.key, top: anchor.top + margin() - scrolled };
    },
  };
}
