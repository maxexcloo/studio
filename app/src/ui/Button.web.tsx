// The shadcn button in legacy's shapes: one amber primary per view, outline secondaries, ghost
// icons and the Dream verdict circles.
import { Icon } from "./Icon";
import type { ButtonProps } from "./types";
import { Button as WebButton } from "./web/button";

const SIZES = { lg: "lg", md: "default", sm: "sm", xl: "lg" } as const;
const ICON_SIZES = { lg: "icon-lg", md: "icon", sm: "icon-sm", xl: "icon-xl" } as const;

export function Button({
  disabled,
  icon,
  iconOnly,
  label,
  onPress,
  shape = "capsule",
  size = "md",
  tone,
  variant = "bordered",
}: ButtonProps) {
  const round = iconOnly || shape === "circle";
  const look =
    variant === "prominent"
      ? tone === "success"
        ? "success"
        : "default"
      : variant === "plain"
        ? "ghost"
        : tone === "danger"
          ? "destructive"
          : tone === "accent"
            ? "tinted"
            : "outline";
  return (
    <WebButton
      aria-label={iconOnly ? label : undefined}
      disabled={disabled}
      onClick={onPress}
      size={round ? ICON_SIZES[size] : SIZES[size]}
      title={iconOnly ? label : undefined}
      variant={look}
    >
      {icon && (
        <Icon
          color="currentColor"
          name={icon}
          size={size === "xl" ? 28 : size === "lg" ? 20 : 16}
        />
      )}
      {!iconOnly && label}
    </WebButton>
  );
}
