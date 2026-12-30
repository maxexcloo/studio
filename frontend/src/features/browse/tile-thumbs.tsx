import { Check, Sparkles } from "lucide";
import { Show } from "solid-js";

import { DISLIKE, Icon, LIKE } from "../../ui/marks/icon";
import { ICON_PILL, PILL, TileButton } from "../../ui/media/tile-corners";
import type { Shown } from "../../ui/media/tile-view";

/**
 * Like and Dislike, a browsed tile's buttons where the gallery's sit: Like saves it and Dislike hides
 * it. Without actions only a liked one's mark shows.
 */
export const BrowseThumbs = (props: {
  saved: boolean;
  actions: Shown;
  onLike: () => void;
  onDislike: () => void;
}) => (
  <span class="flex gap-1">
    <Show when={props.actions !== "never" || props.saved}>
      <TileButton
        label={props.saved ? "Undo Like" : "Like"}
        icon={LIKE}
        on={props.saved ? "text-star" : undefined}
        quiet={props.actions === "never"}
        onClick={() => props.onLike()}
      />
    </Show>
    <Show when={props.actions !== "never"}>
      <TileButton label="Dislike" icon={DISLIKE} onClick={() => props.onDislike()} />
    </Show>
  </span>
);

/** Marks a picture that lists the prompt it was made with. */
export const PromptMark = () => (
  <span class={ICON_PILL} role="img" aria-label="Has Prompt" title="Has Prompt">
    <Icon of={Sparkles} />
  </span>
);
/** Marks a picture whose file carries ComfyUI's settings. */
export const ComfyMark = () => (
  <span class={PILL} title="Has ComfyUI Metadata">
    Comfy
  </span>
);
/** Marks what the gallery already holds. */
export const ImportedMark = () => (
  <span class={ICON_PILL} role="img" aria-label="Imported" title="Imported">
    <Icon of={Check} />
  </span>
);
