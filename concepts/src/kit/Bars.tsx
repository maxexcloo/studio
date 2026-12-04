import type { ReactNode } from "react";

import { useScrollOwner } from "./Surface";

import styles from "./Bars.module.css";

export type BarTone = "clear" | "glass" | "media" | "solid";

type TopBarProps = {
  /** At most two trailing actions; more go in a Menu. */
  actions?: ReactNode;
  /** Back, close or a single leading action. */
  leading?: ReactNode;
  /** Replaces the title, e.g. a Pager indicator. */
  center?: ReactNode;
  title?: string;
  tone?: BarTone;
};

/** The surface's single top bar. Tapping the title scrolls the surface to the top. */
export function TopBar({ actions, center, leading, title, tone = "glass" }: TopBarProps) {
  const owner = useScrollOwner();
  const toTop = () => owner?.current?.scrollTo({ behavior: "smooth", top: 0 });
  return (
    <header className={styles.top} data-bar="top" data-tone={tone}>
      <div className={styles.side}>{leading}</div>
      <div className={styles.center} data-slot={center ? undefined : "title"}>
        {center ?? (
          <button className={styles.title} onClick={toTop} tabIndex={-1} type="button">
            <h1>{title}</h1>
          </button>
        )}
      </div>
      <div className={styles.side} data-end>
        {actions}
      </div>
    </header>
  );
}

type BottomBarProps = {
  children: ReactNode;
  tone?: BarTone;
};

/** The surface's single bottom bar: a composer, a toolbar or both. Rises above the keyboard. */
export function BottomBar({ children, tone = "glass" }: BottomBarProps) {
  return (
    <footer className={styles.bottom} data-bar="bottom" data-tone={tone}>
      {children}
    </footer>
  );
}

/** A row of evenly spaced actions inside a BottomBar. */
export function Toolbar({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div aria-label={label} className={styles.toolbar} role="toolbar">
      {children}
    </div>
  );
}
