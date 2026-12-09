import { Button as KButton } from "@kobalte/core/button";
import { omit, type ComponentProps } from "solid-js";

export type ButtonProps = ComponentProps<typeof KButton> & {
  /** `brand` is the orange Generate; everything else stays monochrome. */
  variant?: "primary" | "secondary" | "tertiary" | "outline" | "ghost" | "danger" | "brand";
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
        props.variant === "brand"
          ? "button--primary button--brand"
          : `button--${props.variant ?? "primary"}`,
        `button--${props.size ?? "md"}`,
        { "button--icon-only": !!props.label },
        props.class,
      ]}
    />
  );
}
