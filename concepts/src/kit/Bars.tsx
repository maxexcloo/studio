import type { ReactNode } from "react";

import { IconButton } from "./Button";
import { useScrollOwner } from "./Surface";

import styles from "./Bars.module.css";

export type BarTone = "clear" | "glass" | "media" | "solid";

type TopBarProps = {
  /** At most two trailing actions; more go in a Menu. */
  actions?: ReactNode;
  /** A single leading action, such as Settings or Close. Ignored when `onBack` is set. */
  leading?: ReactNode;
  /** A pushed page: shows the standard Back button and keeps its title inside a Pager. */
  onBack?: () => void;
  /** Back leaves a SplitView detail for its list; hidden where the list sits beside it. */
  leavesDetail?: boolean;
  title?: string;
  tone?: BarTone;
};

/** The surface's single top bar. Tapping the title scrolls the surface to the top. */
export function TopBar({
  actions,
  leading,
  leavesDetail,
  onBack,
  title,
  tone = "glass",
}: TopBarProps) {
  const owner = useScrollOwner();
  const toTop = () => owner?.current?.scrollTo({ behavior: "smooth", top: 0 });
  return (
    <header
      className={styles.top}
      data-bar="top"
      data-pushed={onBack ? true : undefined}
      data-tone={tone}
    >
      <div className={styles.side}>
        {onBack ? (
          <span data-back={leavesDetail ? "detail" : ""}>
            <IconButton
              icon="back"
              label="Back"
              onPress={onBack}
              tone={tone === "media" ? "media" : "plain"}
            />
          </span>
        ) : (
          leading
        )}
      </div>
      <h1 className={styles.title} data-slot="title" onClick={toTop}>
        {title}
      </h1>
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
