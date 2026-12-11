import { Button as KButton } from "@kobalte/core/button";
import { omit, type ComponentProps } from "solid-js";

export type ButtonProps = ComponentProps<typeof KButton> & {
  /** `primary` is the one brand-coloured button of a view; the rest stay monochrome. */
  variant?: "primary" | "secondary" | "tertiary" | "outline" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  /** Makes the button icon-only, with this as its accessible name and tooltip. */
  label?: string;
};

export function Button(props: ButtonProps) {
  const rest = omit(props, "variant", "size", "label", "class");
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
    />
  );
}
