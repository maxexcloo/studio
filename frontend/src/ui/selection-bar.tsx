import { Portal } from "@solidjs/web";
import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { Show } from "solid-js";

import { Button } from "./button";
import { Icon } from "./icon";
import { Menu, type MenuItem } from "./menu";

/**
 * The selection bar's frame: Exit when given, the count, the Select menu when given and the bulk
 * actions after them, wrapping rather than scrolling. It floats over the page, or with `inline` sits in the panel
 * that holds the list.
 */
export function SelectionBar(props: {
  count: number;
  onExit?: () => void;
  select?: MenuItem[];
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
          ? "shrink-0 bg-overlay shadow-none"
          : "pointer-events-auto fixed inset-x-(--dock-inset) bottom-(--dock-bottom) bg-(--dock-surface) pb-[calc(var(--nest-inset)+var(--dock-pad-bottom))] md:right-auto md:left-1/2 md:w-max md:max-w-[calc(100vw-2*var(--dock-inset))] md:-translate-x-1/2",
      ]}
    >
      <Show when={props.onExit}>
        {(exit) => (
          <Button variant="ghost" label="Exit Selection" class="shrink-0" onClick={exit()}>
            <Icon of={X} />
          </Button>
        )}
      </Show>
      <span class="shrink-0 px-1 text-sm font-medium tabular-nums">{props.count} Selected</span>
      <Show when={props.select}>
        {(items) => (
          <Menu
            label="Select"
            placement="top-start"
            items={items()}
            trigger={(p) => (
              <Button {...p} variant="ghost" size="sm" menu class="shrink-0">
                Select
              </Button>
            )}
          />
        )}
      </Show>
      {props.children}
    </div>
  );
  return (
    <Show when={!props.inline} fallback={bar}>
      <Portal>
        {/* A container, so bar actions name themselves on a wide screen; as wide as the screen, so the bar sits where it would. */}
        <div class="pointer-events-none fixed inset-0 z-(--layer-dock) @container">{bar}</div>
      </Portal>
    </Show>
  );
}
