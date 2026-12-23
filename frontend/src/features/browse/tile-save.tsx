import type { JSX } from "@solidjs/web";
import { Bookmark, Check, Sparkles } from "lucide";
import { Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { Icon } from "../../ui/icon";
import { PILL } from "../gallery/clip";

/**
 * Save in a browser tile's bottom-right corner, where the gallery's Like sits. A phone's tile stays
 * quiet: only a saved one's mark shows.
 */
export const TileSave = (props: { saved: boolean; onToggle: () => void }) => (
  <Show when={desktop() || props.saved}>
    <button
      type="button"
      aria-label={props.saved ? "Saved" : "Save"}
      aria-pressed={props.saved ? "true" : "false"}
      title={props.saved ? "Saved" : "Save"}
      onClick={() => props.onToggle()}
      class="absolute right-0.5 bottom-0.5 grid h-9 w-8 cursor-pointer place-items-center rounded-full text-on-media outline-none pointer-coarse:size-11 [&>span]:focus-visible:ring-2 [&>span]:focus-visible:ring-focus"
    >
      <span
        class={[
          "grid size-7 place-items-center rounded-full",
          props.saved ? "bg-accent text-accent-foreground" : "bg-scrim hover:bg-shade/75",
        ]}
      >
        <Icon of={Bookmark} class={["size-3.5", { "fill-current": props.saved }]} />
      </span>
    </button>
  </Show>
);

/** Where a browser tile's pills sit: top left, as the gallery's, with room left for ⋯. */
export const PILLS =
  "pointer-events-none absolute top-(--tile-inset) left-(--tile-inset) flex max-w-[calc(100%-2.75rem)] items-center gap-1 [&_svg]:size-3.5";
/** Marks a picture that lists the prompt it was made with. */
export const PromptMark = () => (
  <span class={PILL} role="img" aria-label="Has Prompt" title="Has Prompt">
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
  <span class={PILL} role="img" aria-label="Imported" title="Imported">
    <Icon of={Check} />
  </span>
);

/**
 * A browser tile's caption, as the gallery's: over the foot of its picture, its title on one line
 * and a fainter line of detail under it, beside Save. Pinned, or shown on hover or focus.
 */
export const Caption = (props: {
  pinned: boolean;
  title: string;
  /** What kind of thing it is, at the title's end. */
  side?: string | false;
  detail?: JSX.Element;
}) => (
  <span
    class={[
      "pointer-events-none absolute inset-x-0 bottom-0 block bg-linear-to-t from-shade/50 to-transparent pt-6 pr-10 pb-0.5 pl-(--tile-inset) text-left text-xs leading-4 text-on-media transition-opacity duration-(--duration-fast) pointer-coarse:pr-12 pointer-coarse:pb-0",
      !props.pinned &&
        "opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-has-focus-visible:opacity-100",
    ]}
  >
    <span class="flex h-9 flex-col justify-center pointer-coarse:h-11">
      <span class="flex items-baseline gap-2">
        <span class="min-w-0 flex-1 truncate font-medium">{props.title}</span>
        <Show when={props.side}>
          <span class="shrink-0 opacity-80">{props.side}</span>
        </Show>
      </span>
      <span class="flex items-center gap-2 truncate tabular-nums opacity-80 [&_svg]:size-3">
        {props.detail}
      </span>
    </span>
  </span>
);
