import type { ReactNode } from "react";

import styles from "./Stack.module.css";

type Space = 0 | 1 | 2 | 3 | 4 | 6 | 8;

type StackProps = {
  children: ReactNode;
  direction?: "column" | "row";
  /** Steps on the 4 px spacing scale. */
  gap?: Space;
  /** Constrains content to the reading measure and centres it. */
  measure?: boolean;
  padding?: Space;
  wrap?: boolean;
};

/** Layout without inline styles: gaps and padding come only from the spacing scale. */
export function Stack({
  children,
  direction = "column",
  gap = 4,
  measure,
  padding = 0,
  wrap,
}: StackProps) {
  return (
    <div
      className={styles.stack}
      data-direction={direction}
      data-gap={gap}
      data-measure={measure || undefined}
      data-padding={padding}
      data-wrap={wrap || undefined}
    >
      {children}
    </div>
  );
}
