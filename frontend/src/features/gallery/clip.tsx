import { Show } from "solid-js";

import { fileUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";

/** The corner pill a tile shows its length (a clip's) and time in. */
export const CORNER =
  "absolute top-(--tile-inset) right-(--tile-inset) flex max-w-3/4 items-center gap-1 rounded-xl bg-scrim px-2 py-0.75 text-xs leading-4 font-medium text-on-media tabular-nums";

/** A clip playing muted over its tile while `playing`; touch never starts it. */
export function HoverClip(props: { item: StoreMedia; playing: boolean }) {
  return (
    <Show when={props.playing}>
      <video
        src={fileUrl(props.item)}
        autoplay
        muted
        loop
        playsinline
        class="absolute inset-0 size-full object-cover"
      />
    </Show>
  );
}
