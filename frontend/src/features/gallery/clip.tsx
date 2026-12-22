import { Show } from "solid-js";

import { displayUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";

/** The corner pill a tile shows its length (a clip's) and time in. */
/** A tile's small label over its picture. */
export const PILL =
  "flex items-center gap-1 rounded-xl bg-scrim px-2 py-0.75 text-xs leading-4 font-medium text-on-media tabular-nums";
export const CORNER = `absolute top-(--tile-inset) left-(--tile-inset) ${PILL}`;

/** A clip playing muted over its tile while `playing`; touch never starts it. */
export function HoverClip(props: { item: StoreMedia; playing: boolean }) {
  return (
    <Show when={props.playing}>
      <video
        src={displayUrl(props.item)}
        autoplay
        muted
        loop
        playsinline
        class="absolute inset-0 size-full object-cover"
      />
    </Show>
  );
}
