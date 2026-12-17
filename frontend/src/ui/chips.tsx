import { Button as KButton } from "@kobalte/core/button";
import { ToggleGroup } from "@kobalte/core/toggle-group";
import type { JSX } from "@solidjs/web";
import { Check, X } from "lucide";
import { For, Show } from "solid-js";

import { Icon } from "./icon";
import { dataTrue } from "./state";

/** An on/off chip: grey, one step raised with a check when on, 44 px tall on touch screens. */
const TOGGLE = [
  "relative isolate inline-flex h-10 w-fit max-w-full origin-center transform-gpu items-center justify-center gap-1.5 rounded-field px-4 text-sm font-medium whitespace-nowrap outline-none select-none no-highlight cursor-(--cursor-interactive) pointer-coarse:min-h-11 md:h-9",
  "bg-default text-current [transition:transform_250ms_var(--ease-smooth),background-color_100ms_var(--ease-out),box-shadow_100ms_var(--ease-out)] motion-reduce:transition-none active:scale-97 focus-visible:status-focused disabled:status-disabled",
  "not-data-[selected=true]:hover:bg-default-hover not-data-[selected=true]:active:bg-default-hover data-[selected=true]:bg-segment data-[selected=true]:text-segment-foreground data-[selected=true]:shadow-surface",
  "[&_svg]:pointer-events-none [&_svg]:-mx-0.5 [&_svg]:my-0.5 [&_svg]:size-5 [&_svg]:shrink-0 [&_svg]:self-center sm:[&_svg]:my-1 sm:[&_svg]:size-4",
];

const TONES = {
  default: "text-default-foreground",
  accent: "text-accent-soft-foreground",
  warning: "text-warning-soft-foreground",
  danger: "text-danger-soft-foreground",
};

/**
 * A chip: a value, a tag or a record's flag. With `onClick` the chip is the button; with `onRemove`
 * it ends in a remove button, and `onClick` then acts on its text.
 */
export function Chip(props: {
  children: JSX.Element;
  size?: "sm" | "md";
  tone?: "default" | "accent" | "warning" | "danger";
  onClick?: () => void;
  onRemove?: () => void;
  /** The remove button's accessible name. */
  removeLabel?: string;
  title?: string;
  pressed?: boolean;
  disabled?: boolean;
}) {
  const cls = () => [
    "inline-flex w-fit shrink-0 items-center gap-1 rounded-2xl bg-default text-xs leading-5 font-medium",
    TONES[props.tone ?? "default"],
    props.size === "sm" ? "px-1" : "px-2 py-0.5",
    { "pointer-coarse:min-h-11": !!props.onClick || !!props.onRemove },
  ];
  const action = (cls?: JSX.ClassValue) => (
    <KButton
      class={cls}
      title={props.title}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed ? "true" : "false"}
      disabled={props.disabled}
      onClick={() => props.onClick?.()}
    >
      {props.children}
    </KButton>
  );
  return (
    <Show
      when={props.onRemove}
      fallback={
        <Show when={props.onClick} fallback={<span class={cls()}>{props.children}</span>}>
          {action(cls())}
        </Show>
      }
    >
      <span class={cls()}>
        <Show when={props.onClick} fallback={props.children}>
          {action("flex min-h-6 items-center gap-1")}
        </Show>
        <KButton
          class="-mr-1 grid size-6 place-items-center rounded-full hover:bg-default"
          aria-label={props.removeLabel}
          onClick={() => props.onRemove?.()}
        >
          <Icon of={X} class="size-3" />
        </KButton>
      </span>
    </Show>
  );
}

/** One on/off chip; `radio` makes it one of a radiogroup's choices. */
export function ToggleChip(props: {
  children: JSX.Element;
  pressed: boolean;
  onChange: (on: boolean) => void;
  radio?: boolean;
}) {
  const on = () => (props.pressed ? "true" : "false");
  return (
    <KButton
      role={props.radio ? "radio" : undefined}
      aria-checked={props.radio ? on() : undefined}
      aria-pressed={props.radio ? undefined : on()}
      data-selected={dataTrue(props.pressed)}
      class={TOGGLE}
      onClick={() => props.onChange(!props.pressed)}
    >
      <Show when={props.pressed}>
        <Icon of={Check} />
      </Show>
      {props.children}
    </KButton>
  );
}

/** Multi-select toggle chips. */
export function Chips(props: {
  value: string[];
  onChange: (v: string[]) => void;
  options: string[];
  label: string;
}) {
  return (
    <ToggleGroup
      multiple
      value={props.value}
      onChange={props.onChange}
      aria-label={props.label}
      class="flex flex-wrap gap-2"
    >
      <For each={props.options}>
        {(o) => (
          <ToggleGroup.Item
            value={o}
            data-selected={dataTrue(props.value.includes(o))}
            class={TOGGLE}
          >
            <Show when={props.value.includes(o)}>
              <Icon of={Check} />
            </Show>
            {o}
          </ToggleGroup.Item>
        )}
      </For>
    </ToggleGroup>
  );
}
