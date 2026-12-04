import type { ReactNode } from "react";

import styles from "./SplitView.module.css";

type SplitViewProps = {
  /** The selected record, usually a Surface whose TopBar has `onBack` on phones. */
  detail: ReactNode;
  /** The list, usually a Surface. */
  sidebar: ReactNode;
  /** On phones only one pane shows: the detail when true, the sidebar otherwise. */
  showDetail: boolean;
};

/** Sidebar and detail side by side on wide screens; one at a time on phones. */
export function SplitView({ detail, showDetail, sidebar }: SplitViewProps) {
  return (
    <div className={styles.split} data-show={showDetail ? "detail" : "sidebar"}>
      <div className={styles.sidebar}>{sidebar}</div>
      <div className={styles.detail}>{detail}</div>
    </div>
  );
}
