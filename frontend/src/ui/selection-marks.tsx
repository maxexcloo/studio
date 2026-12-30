import { Check } from "lucide";
import { Show } from "solid-js";

import { Icon } from "./icon";

/**
 * A selectable item's tick: in its picture's corner, or `inline` in a row or a card's heading; `n`
 * numbers it where the order of what is picked matters. `hover` leaves it out until it is on or its
 * `group` is hovered or focused, where the screen has a hover; a touch screen always shows it.
 * `square` is for a square picture, which nothing round sits on.
 */
export const Tick = (props: {
  on?: boolean;
  inline?: boolean;
  n?: number;
  hover?: boolean;
  square?: boolean;
}) => (
  <span
    class={[
      "pointer-events-none grid size-6 shrink-0 place-items-center border-2",
      props.square ? "rounded-sm" : "rounded-full",
      props.inline ? "border-muted" : "absolute top-(--tile-inset) left-(--tile-inset)",
      props.on
        ? [
            "tick bg-accent text-accent-foreground",
            props.inline ? "border-accent" : "border-on-media",
          ]
        : !props.inline && "border-on-media/80 bg-veil",
      props.hover &&
        !props.on &&
        "transition-opacity duration-(--duration-fast) [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-has-focus-visible:opacity-100",
    ]}
  >
    <Show when={props.on}>
      <Show when={props.n} fallback={<Icon of={Check} class="size-3.5" />}>
        <span class="text-xs font-semibold tabular-nums">{props.n}</span>
      </Show>
    </Show>
  </span>
);

/**
 * The accent ring around what is selected, with its container's corners. In a `flat` phone grid,
 * whose tiles meet edge to edge, it dims the picture instead; it goes before the tick, which shows
 * over it.
 */
export const Ring = (props: { flat?: boolean }) => (
  <span
    class={[
      "pointer-events-none absolute inset-0 rounded-[inherit]",
      props.flat
        ? "max-md:bg-veil md:z-1 md:ring-3 md:ring-accent md:ring-inset"
        : "z-1 ring-3 ring-accent ring-inset",
    ]}
  />
);

/** The one box a choice that turns on and off by itself shows, in menus, pickers and forms; the row or label round it is the control. */
export const CheckBox = (props: { on: boolean }) => (
  <span
    aria-hidden="true"
    class={[
      "flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors duration-(--duration-fast) motion-reduce:transition-none",
      props.on ? "border-transparent bg-accent text-accent-foreground" : "border-muted",
    ]}
  >
    <Show when={props.on}>
      <Icon of={Check} class="size-3" />
    </Show>
  </span>
);
