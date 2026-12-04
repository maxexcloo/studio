import type { ReactNode } from "react";

import { Icon, type IconName } from "./Icon";

import styles from "./State.module.css";

export type StateKind = "empty" | "failed" | "loading" | "offline" | "paused";

const ICONS: Record<StateKind, IconName | undefined> = {
  empty: "dream",
  failed: "warning",
  loading: undefined,
  offline: "offline",
  paused: "pause",
};

type StateProps = {
  /** At most one action, e.g. Retry or Resume. */
  action?: ReactNode;
  /** Always explains what happened and what happens next. */
  description: string;
  kind: StateKind;
  title: string;
  /** "page" fills its container; "inline" is a compact banner. */
  variant?: "inline" | "page";
};

/** Every non-ready state is visible and explained; nothing fails silently or loads blankly. */
export function State({ action, description, kind, title, variant = "page" }: StateProps) {
  const icon = ICONS[kind];
  return (
    <div
      aria-live={kind === "loading" ? "polite" : undefined}
      className={styles.state}
      data-kind={kind}
      data-variant={variant}
      role={kind === "failed" || kind === "offline" ? "alert" : "status"}
    >
      <span className={styles.icon}>
        {icon ? <Icon name={icon} /> : <span className={styles.spinner} />}
      </span>
      <div className={styles.text}>
        <strong>{title}</strong>
        <p>{description}</p>
      </div>
      {action}
    </div>
  );
}
