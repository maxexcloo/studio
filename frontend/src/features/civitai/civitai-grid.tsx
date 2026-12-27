import type { JSX } from "@solidjs/web";
import { createEffect, untrack } from "solid-js";

import { columnsOn } from "../../lib/columns";
import { onScrollFrame } from "../../lib/scroll-frame";
import { fadeIn } from "../../theme/motion";
import { createPlaced, Masonry } from "../browse/masonry";
import { flush, view } from "./civitai-options";

/** Where each listing was left, so returning to it from Studio or another tab lands there. */
const places = new Map<string, number>();

/** A listing's masonry, one column wide as a feed, which keeps its place in the listing `place` names. */
export function Grid<T extends { key: string }>(props: {
  items: T[];
  place: string;
  height: (item: T, lane: number) => number;
  thumbnail: (item: T) => string | undefined;
  children: (item: () => T) => JSX.Element;
}) {
  const place = untrack(() => props.place);
  // A listing come back to shows as it was left, without the fade a new one arrives with.
  let back = places.has(place);
  const left = places.get(place) ?? 0;
  places.set(place, left);
  let root!: HTMLElement;
  const placed = createPlaced();
  // Back to where the listing was left once it is laid out, and only then noting where it goes.
  createEffect(
    () => (placed.box().width ? placed.scroller() : undefined),
    (el) => {
      if (!el) return;
      el.scrollTop = places.get(place) ?? left;
      // Hidden, what scrolls is another view's.
      return onScrollFrame(el, (top) => void (root.clientWidth && places.set(place, top)));
    },
  );
  createEffect(
    () => view.display,
    () => {
      if (!back) fadeIn(root);
      back = false;
    },
  );
  return (
    <div
      ref={(el) => {
        root = el;
        placed.ref(el);
      }}
      class={["shrink-0", { "mx-auto w-full max-w-2xl": view.display === "feed" }]}
    >
      <Masonry
        items={props.items}
        keyOf={(item) => item.key}
        placed={placed}
        columns={view.display === "feed" ? 1 : columnsOn(view.columns)}
        flush={flush()}
        square={view.display === "grid"}
        height={props.height}
        thumbnail={props.thumbnail}
      >
        {props.children}
      </Masonry>
    </div>
  );
}
