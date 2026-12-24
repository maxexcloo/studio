import { Bookmark, Check, Sparkles } from "lucide";
import { Show } from "solid-js";

import { Icon } from "../../ui/icon";
import { ICON_PILL, PILL, TileButton } from "../../ui/tile-corners";
import type { Shown } from "../../ui/tile-view";

/**
 * Save, a browser tile's button where the gallery's Like sits. Without actions only a saved one's
 * mark shows.
 */
export const TileSave = (props: { saved: boolean; actions: Shown; onToggle: () => void }) => (
  <Show when={props.actions !== "never" || props.saved}>
    <TileButton
      label={props.saved ? "Saved" : "Save"}
      icon={Bookmark}
      pressed={props.saved}
      on={props.saved ? "text-star" : undefined}
      quiet={props.actions === "never"}
      onClick={() => props.onToggle()}
    />
  </Show>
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
