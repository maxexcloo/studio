import { Button as KButton } from "@kobalte/core/button";
import { ChevronDown, X } from "lucide";
import { omit, Show, type ComponentProps } from "solid-js";

import { withKeys } from "../../lib/keys/shortcuts";
import { badge } from "../../lib/values/format";
import { Spinner } from "../marks/empty";
import { Icon } from "../marks/icon";

export type ButtonProps = ComponentProps<typeof KButton> & {
  /** `primary` is the one brand-coloured button of a view; `accent` is a selected chip, in the preset's accent; the rest stay monochrome. */
  variant?: "primary" | "accent" | "secondary" | "tertiary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  /** Recolours the text and icon: faded beside the content, in danger for what deletes, or the colour around it, as over media. */
  tone?: "muted" | "danger" | "current";
  /** Makes the button icon-only, with this as its accessible name and tooltip. */
  label?: string;
  /** The shortcut that presses it, as registered, which its tooltip adds. */
  keys?: string;
  /** Opens a menu: a caret follows the text. */
  menu?: boolean;
  /** At work on its press: a spinner leads its text, or stands in for a lone icon, and it takes no more presses. */
  pending?: boolean;
};

export function Button(props: ButtonProps) {
  const variant = () => props.variant ?? "primary";
  const rest = omit(
    props,
    "variant",
    "size",
    "tone",
    "label",
    "keys",
    "menu",
    "pending",
    "class",
    "children",
  );
  return (
    <KButton
      aria-label={props.label}
      {...rest}
      disabled={props.disabled || props.pending}
      // A title of its own wins; one left undefined keeps the name.
      title={props.title ?? (props.label && withKeys(props.label, props.keys))}
      class={[
        "button",
        `button--${variant() === "accent" ? "primary" : variant()}`,
        { "button--brand": variant() === "primary" },
        `button--${props.size ?? "md"}`,
        { "button--icon-only": !!props.label },
        {
          "text-muted": props.tone === "muted",
          "text-danger": props.tone === "danger",
          "text-current": props.tone === "current",
        },
        props.class,
      ]}
    >
      <Show when={props.pending}>
        <Spinner />
      </Show>
      <Show when={!(props.pending && props.label)}>{props.children}</Show>
      <Show when={props.menu}>
        <Icon of={ChevronDown} class="shrink-0 opacity-60 pointer-coarse:size-4!" />
      </Show>
    </KButton>
  );
}

/**
 * A control's count, capped at 99+, a small pill on the top-right corner of its centred icon,
 * growing left so it stays inside the control; `danger` marks a failure.
 * Decorative: the control is `relative` and its title carries the detail.
 */
export const CountBadge = (props: { count: number; danger?: boolean }) => (
  <span
    aria-hidden="true"
    class={[
      "pointer-events-none absolute top-[calc(50%-0.9375rem)] right-[max(0.125rem,calc(50%-1.125rem))] min-w-3.5 rounded-full px-1 text-center text-[0.5625rem] leading-3.5 font-semibold tabular-nums",
      props.danger ? "bg-danger text-danger-foreground" : "bg-brand text-brand-foreground",
    ]}
  >
    {badge(props.count)}
  </span>
);

/** The × that ends a removable chip, such as a filter; `class` sizes it to its chip. */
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
