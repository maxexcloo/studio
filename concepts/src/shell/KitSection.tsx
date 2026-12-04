import type { ReactNode } from "react";

import styles from "./KitPage.module.css";

export function KitSection({ children, title }: { children: ReactNode; title: string }) {
  return (
    <section className={styles.section}>
      <h2 className={styles.heading}>{title}</h2>
      {children}
    </section>
  );
}
