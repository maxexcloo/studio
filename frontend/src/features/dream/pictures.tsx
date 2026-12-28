import { For } from "solid-js";

import { displayUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";

/** One of a character's pictures; `whole` shows all of it rather than filling its place, which would cut off a head or feet. */
export type Picture = { label: string; whole: boolean; media: StoreMedia };

/** A character's pictures over their card, each opening in the viewer. */
export const Pictures = (props: {
  of: Picture[];
  /** The card is on top, so its pictures open. */
  active: boolean;
  onOpen: (media: StoreMedia) => void;
}) => (
  <div
    role="group"
    aria-label="Pictures"
    class="absolute inset-0 grid auto-rows-fr grid-cols-2 gap-1 md:grid-cols-3"
  >
    <For each={props.of} keyed={(p) => p.media.id}>
      {(p) => (
        <button
          type="button"
          aria-label={p().label}
          disabled={!props.active}
          onClick={() => props.onOpen(p().media)}
          class="min-h-0 cursor-pointer overflow-hidden bg-default focus-visible:status-focused"
        >
          <img
            src={displayUrl(p().media)}
            alt=""
            draggable="false"
            decoding="async"
            class={["size-full select-none", p().whole ? "object-contain" : "object-cover"]}
          />
        </button>
      )}
    </For>
  </div>
);
