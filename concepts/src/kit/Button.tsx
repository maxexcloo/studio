import type { ReactNode } from "react";
import {
  Button as AriaButton,
  type ButtonProps as AriaButtonProps,
  ToggleButton,
  type ToggleButtonProps,
} from "react-aria-components";

import { Icon, type IconName } from "./Icon";

import styles from "./Button.module.css";

export type ButtonVariant = "danger" | "plain" | "primary" | "secondary";
/** `filled`: a quiet solid circle, as for Close on every sheet in either scheme. */
export type IconTone = "filled" | "glass" | "media" | "plain" | "primary";

type ButtonProps = Omit<AriaButtonProps, "children" | "className" | "style"> & {
  children: ReactNode;
  icon?: IconName;
  /** One filled primary per state; everything else is secondary or plain. */
  variant?: ButtonVariant;
  wide?: boolean;
};

export function Button({ children, icon, variant = "secondary", wide, ...props }: ButtonProps) {
  return (
    <AriaButton
      {...props}
      className={styles.button}
      data-variant={variant}
      data-wide={wide || undefined}
    >
      {icon && <Icon name={icon} size="small" />}
      <span className={styles.label}>{children}</span>
    </AriaButton>
  );
}

type IconButtonProps = Omit<AriaButtonProps, "children" | "className" | "style"> & {
  icon: IconName;
  /** Accessible name; icon-only controls always have one. */
  label: string;
  tone?: IconTone;
};

export function IconButton({ icon, label, tone = "plain", ...props }: IconButtonProps) {
  return (
    <AriaButton {...props} aria-label={label} className={styles.icon} data-tone={tone}>
      <span className={styles.iconFace}>
        <Icon name={icon} />
      </span>
    </AriaButton>
  );
}

type IconToggleProps = Omit<ToggleButtonProps, "children" | "className" | "style"> & {
  icon: IconName;
  /** Shown while selected, e.g. "sound" over "muted"; defaults to `icon`. */
  selectedIcon?: IconName;
  label: string;
  tone?: IconTone;
};

/** An icon button with an on/off state (like, mute, keep), announced as pressed. */
export function IconToggle({
  icon,
  label,
  selectedIcon,
  tone = "plain",
  ...props
}: IconToggleProps) {
  return (
    <ToggleButton {...props} aria-label={label} className={styles.icon} data-tone={tone}>
      {({ isSelected }) => (
        <span className={styles.iconFace}>
          <Icon name={isSelected && selectedIcon ? selectedIcon : icon} />
        </span>
      )}
    </ToggleButton>
  );
}
