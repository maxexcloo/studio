import type { JSX } from "@solidjs/web";
import { createEffect, untrack } from "solid-js";

import { columnsOn } from "../../lib/screen/columns";
import { fadeIn } from "../../lib/screen/motion";
import { onScrollFrame } from "../../lib/scroll/scroll-frame";
import { createPlaced, Masonry } from "../browse/masonry";
import { mediaOf, modelOf, type Entry } from "./civitai-menu";
import { flush, view } from "./civitai-options";
import { feedHeight } from "./civitai-tiles";

/** Where each listing was left, so returning to it from Studio or another tab lands there. */
const places = new Map<string, number>();

/** A tile's height for its lane: a feed's card, a grid's even tiles or a masonry's own shapes. */
const height = (e: Entry, lane: number) => {
  if (view.display === "feed") return feedHeight(e, lane);
  const of = mediaOf(e) ?? modelOf(e)!.modelVersions?.[0]?.images?.[0];
  const shape = Math.min(2.2, Math.max(0.5, (of && of.width / of.height) || 1));
  const even = modelOf(e) ? 0.8 : 1;
  return lane / (view.display === "grid" ? even : shape);
};
const thumbnail = (e: Entry) =>
  (mediaOf(e) ?? modelOf(e)!.modelVersions?.[0]?.images?.[0])?.thumbnail;

/** A listing's masonry, one column wide as a feed, which keeps its place in the listing `place` names. */
export function Grid(props: {
  items: Entry[];
  place: string;
  children: (item: () => Entry) => JSX.Element;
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
        height={height}
        thumbnail={thumbnail}
      >
        {props.children}
      </Masonry>
    </div>
  );
}
