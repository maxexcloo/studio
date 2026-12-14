import { Button as KButton } from "@kobalte/core/button";
import { ChevronDown } from "lucide";
import { omit, Show, type ComponentProps } from "solid-js";

import { Icon } from "./icon";

export type ButtonProps = ComponentProps<typeof KButton> & {
  /** `primary` is the one brand-coloured button of a view; the rest stay monochrome. */
  variant?: "primary" | "secondary" | "tertiary" | "outline" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  /** Makes the button icon-only, with this as its accessible name and tooltip. */
  label?: string;
  /** Opens a menu: a caret follows the text. */
  menu?: boolean;
};

export function Button(props: ButtonProps) {
  const rest = omit(props, "variant", "size", "label", "menu", "class", "children");
  return (
    <KButton
      aria-label={props.label}
      title={props.label}
      {...rest}
      class={[
        "button",
        `button--${props.variant ?? "primary"}`,
        { "button--brand": (props.variant ?? "primary") === "primary" },
        `button--${props.size ?? "md"}`,
        { "button--icon-only": !!props.label },
        props.class,
      ]}
    >
      {props.children}
      <Show when={props.menu}>
        <Icon of={ChevronDown} class="shrink-0 opacity-60" />
      </Show>
    </KButton>
  );
}
