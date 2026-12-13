import type { JSX } from "@solidjs/web";
import { Check, ChevronDown } from "lucide";
import { Show } from "solid-js";

import { Icon } from "../../ui/icon";
import { Popup } from "../../ui/popup";

type ChipProps = {
  /** The popup's title and the chip's accessible name. */
  label: string;
  /** What the chip shows; omitted for icon-only chips. */
  text?: JSX.Element;
  icon?: JSX.Element;
  active?: boolean;
  /** Phones keep a small anchored popover rather than a sheet. */
  floating?: boolean;
  /** Chips beside full-height controls, such as the actions row, match them. */
  size?: "md" | "sm";
  class?: string;
  footer?: JSX.Element | ((close: () => void) => JSX.Element);
  children: (close: () => void) => JSX.Element;
};

/** A composer chip: a pill that opens its picker, anchored on desktop and a sheet on phones. */
export function Chip(props: ChipProps) {
  return (
    <Popup
      title={props.label}
      floating={props.floating}
      class={props.class}
      footer={props.footer}
      trigger={(p) => (
        <button
          {...p}
          type="button"
          aria-label={props.text ? undefined : props.label}
          title={props.text ? undefined : props.label}
          class={[
            "button shrink-0 gap-1.5 [&_svg]:size-4",
            `button--${props.size ?? "sm"}`,
            props.active ? "button--primary" : "button--secondary",
            { "button--icon-only": !props.text },
          ]}
        >
          {props.icon}
          <Show when={props.text}>
            <span class="max-w-44 truncate">{props.text}</span>
            <Icon of={ChevronDown} class="size-3.5! opacity-60" />
          </Show>
        </button>
      )}
    >
      {props.children}
    </Popup>
  );
}

/** One row of a picker list; `on` marks the current choice. */
export function Choice(props: {
  on?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: JSX.Element;
  hint?: JSX.Element;
}) {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={() => props.onClick()}
      aria-pressed={props.on ? "true" : "false"}
      class="flex min-h-9 w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-default disabled:opacity-40 pointer-coarse:min-h-11"
    >
      <span class="min-w-0 flex-1">
        {props.children}
        <Show when={props.on}>
          <Icon of={Check} class="ml-2 inline" />
        </Show>
      </span>
      <Show when={props.hint}>
        <span class="shrink-0 text-xs text-muted tabular-nums">{props.hint}</span>
      </Show>
    </button>
  );
}
