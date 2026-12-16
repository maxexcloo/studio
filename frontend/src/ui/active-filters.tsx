import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { Show } from "solid-js";

import { Button } from "./button";
import { Icon } from "./icon";
import { Popup } from "./popup";

/** One active filter: its label optionally opens just that choice; ✕ removes it. */
export function FilterChip(props: {
  label: string;
  onRemove: () => void;
  edit?: (close: () => void) => JSX.Element;
  title?: string;
}) {
  return (
    <span class="flex h-9 items-center rounded-md bg-default text-sm md:h-8">
      <Show when={props.edit} fallback={<span class="pl-3">{props.label}</span>}>
        {(edit) => (
          <Popup
            title={props.title ?? props.label}
            floating
            placement="bottom-start"
            trigger={(p) => (
              <button type="button" {...p} class="h-full rounded-md pl-3 hover:underline">
                {props.label}
              </button>
            )}
          >
            {(close) => edit()(close)}
          </Popup>
        )}
      </Show>
      <button
        type="button"
        aria-label={`Remove ${props.label}`}
        onClick={() => props.onRemove()}
        class="grid h-full w-9 place-items-center rounded-md text-muted hover:text-foreground md:w-8"
      >
        <Icon of={X} class="size-3.5" />
      </button>
    </span>
  );
}

/** The active filters under a toolbar, one tap each to remove, with Clear All; nothing when none. */
export function ActiveFilters(props: {
  active: unknown;
  onClear: () => void;
  children: JSX.Element;
  /** In the toolbar's row, scrolling sideways rather than wrapping under it. */
  inline?: boolean;
}) {
  return (
    <Show when={props.active}>
      <div
        class={[
          "flex gap-2",
          props.inline
            ? "min-w-0 items-center overflow-x-auto [scrollbar-width:none]"
            : "flex-wrap pb-3",
        ]}
      >
        {props.children}
        <Button size="sm" variant="ghost" class="shrink-0 font-normal" onClick={props.onClear}>
          Clear All
        </Button>
      </div>
    </Show>
  );
}
