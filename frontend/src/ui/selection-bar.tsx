import { Portal } from "@solidjs/web";
import type { JSX } from "@solidjs/web";
import { Check, X } from "lucide";
import { onCleanup, Show } from "solid-js";

import { fadeOutCopy } from "../theme/motion";
import { Button } from "./button";
import { Icon } from "./icon";

/**
 * The selection bar's frame: Exit when given, the count, All when given and the bulk actions after
 * them, wrapping rather than scrolling. It floats over the page, or with `inline` over the foot of the
 * panel that holds the list, only as wide as what it holds.
 */
export function SelectionBar(props: {
  count: number;
  /** A bulk action is running, so the count is announced once it settles. */
  busy?: boolean;
  onExit?: () => void;
  /** Selects everything listed; `total` greys it once all of them are. */
  onAll?: () => void;
  total?: number;
  inline?: boolean;
  children?: JSX.Element;
}) {
  const bar = (
    <div
      role="toolbar"
      aria-label="Selection"
      class={[
        "flex animate-rise flex-wrap items-center gap-1 nest-bar border-border",
        props.inline
          ? "pointer-events-auto mx-auto w-fit max-w-full shrink-0 bg-overlay"
          : "pointer-events-auto fixed inset-x-(--dock-inset) bottom-(--dock-bottom) bg-overlay md:right-auto md:left-1/2 md:w-max md:max-w-[calc(100vw-2*(var(--content-inset)+var(--dock-inset)))] md:-translate-x-1/2",
      ]}
    >
      <Show when={props.onExit}>
        {(exit) => (
          <Button variant="ghost" label="Exit Selection" class="shrink-0" onClick={exit()}>
            <Icon of={X} />
          </Button>
        )}
      </Show>
      <span
        role="status"
        aria-busy={props.busy ? "true" : undefined}
        class="shrink-0 px-1 text-sm font-medium tabular-nums"
      >
        {props.count} Selected
      </span>
      <Show when={props.onAll}>
        {(all) => (
          <Button
            variant="ghost"
            size="sm"
            class="shrink-0"
            disabled={props.total !== undefined && props.count >= props.total}
            onClick={() => all()()}
          >
            All
          </Button>
        )}
      </Show>
      {props.children}
    </div>
  );
  let layer: HTMLDivElement | undefined;
  onCleanup(() => fadeOutCopy(layer));
  return (
    <Show when={!props.inline} fallback={bar}>
      <Portal>
        {/* A container, so bar actions name themselves on a wide screen; as wide as the screen, so the bar sits where it would. */}
        <div ref={layer} class="pointer-events-none fixed inset-0 z-(--layer-dock) @container">
          {bar}
        </div>
      </Portal>
    </Show>
  );
}

/**
 * A selectable item's tick: in its picture's corner, or `inline` in a row or a card's heading; `n`
 * numbers it where the order of what is picked matters. `hover` leaves it out until it is on or its
 * `group` is hovered or focused, where the screen has a hover; a touch screen always shows it.
 */
export const Tick = (props: { on?: boolean; inline?: boolean; n?: number; hover?: boolean }) => (
  <span
    class={[
      "pointer-events-none grid size-6 shrink-0 place-items-center rounded-full border-2",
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
