import { Expand, Shrink } from "lucide";
import { Show } from "solid-js";

import { Icon } from "../../ui/icon";
import { MEDIA_CONTROL, revealed } from "./clip";

/** The media's bottom corners, the same on every kind, above a video's seek strip. */
/** Above the media's bottom edge, or in Full Screen above its verdicts. */
const corner = (alone: boolean) =>
  alone
    ? "absolute bottom-20 z-(--layer-raised) mb-(--safe-bottom)"
    : "absolute bottom-6 z-(--layer-raised)";

/**
 * A card's bottom corners: what is showing at the left, always there when there is a choice, and
 * Full Screen at the right, shown with the media's other controls, which opens and leaves Media
 * Alone.
 */
export function Corners(props: {
  original?: { on: boolean; toggle: () => void };
  alone: boolean;
  controls: boolean;
  toggleAlone: () => void;
}) {
  return (
    <>
      <Show when={props.original}>
        {(o) => (
          <button
            type="button"
            data-no-swipe
            aria-pressed={o().on ? "true" : "false"}
            onClick={() => o().toggle()}
            class={[MEDIA_CONTROL, corner(props.alone), "left-3 px-4 text-sm"]}
          >
            {o().on ? "Original" : "Current"}
          </button>
        )}
      </Show>
      <button
        type="button"
        data-no-swipe
        aria-label={props.alone ? "Leave Full Screen" : "Full Screen"}
        onClick={() => props.toggleAlone()}
        class={[MEDIA_CONTROL, corner(props.alone), "right-3", revealed(props.controls)]}
      >
        <Icon of={props.alone ? Shrink : Expand} class="size-5" />
      </button>
    </>
  );
}
