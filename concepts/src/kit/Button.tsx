import type { ReactNode } from "react";
import { Button as AriaButton, type ButtonProps as AriaButtonProps } from "react-aria-components";

import { Icon, type IconName } from "./Icon";

import styles from "./Button.module.css";

export type ButtonVariant = "danger" | "plain" | "primary" | "secondary";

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
      <span>{children}</span>
    </AriaButton>
  );
}

type IconButtonProps = Omit<AriaButtonProps, "children" | "className" | "style"> & {
  icon: IconName;
  /** Accessible name; icon-only controls always have one. */
  label: string;
  tone?: "glass" | "media" | "plain" | "primary";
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
