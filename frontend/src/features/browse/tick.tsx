import { Check } from "lucide";
import { Show } from "solid-js";

import { Icon } from "../../ui/icon";

/** A selectable tile's tick, as the gallery's: in its picture's corner, or `inline` in a card's heading. */
export const Tick = (props: { on?: boolean; inline?: boolean }) => (
  <span
    class={[
      "pointer-events-none grid size-6 shrink-0 place-items-center rounded-full border-2",
      props.inline ? "border-muted" : "absolute top-(--tile-inset) left-(--tile-inset)",
      props.on
        ? "tick border-on-media bg-accent text-accent-foreground"
        : !props.inline && "border-on-media/80 bg-veil",
    ]}
  >
    <Show when={props.on}>
      <Icon of={Check} class="size-3.5" />
    </Show>
  </span>
);

/** The accent ring around what is selected, with its container's corners. */
export const Ring = () => (
  <span class="pointer-events-none absolute inset-0 z-1 rounded-[inherit] ring-3 ring-accent ring-inset" />
);
