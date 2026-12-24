import { Button as KButton } from "@kobalte/core/button";
import type { JSX } from "@solidjs/web";
import { Check, X } from "lucide";
import { For, Show } from "solid-js";

import { Icon } from "./icon";

/** An on/off chip: grey, a step darker with a check when on; its tap target reaches to 44 px on touch screens. */
const TOGGLE = [
  "relative isolate inline-flex h-9 w-fit max-w-full touch-target items-center justify-center gap-1.5 rounded-field px-4 text-sm font-medium whitespace-nowrap outline-none select-none no-highlight cursor-(--cursor-interactive) ",
  "bg-default text-current [transition:background-color_var(--duration-fast)_var(--ease-out),box-shadow_var(--duration-fast)_var(--ease-out)] motion-reduce:transition-none focus-visible:status-focused disabled:status-disabled",
  "hover:bg-default-hover active:bg-default-hover data-pressed:bg-(--selected) aria-[pressed=true]:bg-(--selected) aria-[checked=true]:bg-(--selected)",
  "[&_svg]:pointer-events-none [&_svg]:-mx-0.5 [&_svg]:my-1 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:self-center pointer-coarse:[&_svg]:my-0.5 pointer-coarse:[&_svg]:size-5",
];

const TONES = {
  default: "text-default-foreground",
  accent: "text-accent-soft-foreground",
  warning: "text-warning-soft-foreground",
  danger: "text-danger-soft-foreground",
};

/** The × that ends a removable chip, a filter or a search's token; `class` sizes it to its chip. */
export const RemoveButton = (props: { label: string; onRemove: () => void; class: string }) => (
  <button
    type="button"
    aria-label={props.label}
    title={props.label}
    // Keeps focus where it was, as in the search field a token sits in.
    onPointerDown={(e) => e.preventDefault()}
    onClick={() => props.onRemove()}
    class={[
      "grid shrink-0 touch-target cursor-pointer place-items-center rounded-[inherit] text-muted outline-none hover:text-foreground focus-visible:status-focused",
      props.class,
    ]}
  >
    <Icon of={X} class="size-3.5" />
  </button>
);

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
    "inline-flex w-fit shrink-0 items-center gap-1 rounded-field bg-default px-2 text-xs leading-5 font-medium",
    TONES[props.tone ?? "default"],
    // A small chip sits inline in a line of text, so it adds no height.
    props.size !== "sm" && "py-0.5",
    // A chip that acts stays compact on touch screens: its 44 px target reaches past it.
    (props.onClick || props.onRemove) && "touch-target pointer-coarse:min-h-8",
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
          {action("flex min-h-6 items-center gap-1 text-left")}
        </Show>
        <RemoveButton
          label={props.removeLabel ?? "Remove"}
          onRemove={() => props.onRemove?.()}
          class="-mr-1 size-6"
        />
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
      class={TOGGLE}
      onClick={() => props.onChange(!props.pressed)}
    >
      {props.children}
      <Show when={props.pressed}>
        <Icon of={Check} />
      </Show>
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
    // Plain toggles: a toggle group clears what is chosen at Escape and keeps its popup open.
    <div role="group" aria-label={props.label} class="flex flex-wrap gap-2">
      <For each={props.options}>
        {(o) => (
          <ToggleChip
            pressed={props.value.includes(o)}
            onChange={(on) =>
              props.onChange(on ? [...props.value, o] : props.value.filter((v) => v !== o))
            }
          >
            {o}
          </ToggleChip>
        )}
      </For>
    </div>
  );
}
