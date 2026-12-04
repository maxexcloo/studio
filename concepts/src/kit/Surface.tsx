import { createContext, type ReactNode, type RefObject, use, useLayoutEffect, useRef } from "react";

import styles from "./Surface.module.css";

const ScrollOwner = createContext<RefObject<HTMLDivElement | null> | null>(null);

/** The enclosing Surface's single vertical scroller, for virtualised content and scroll-to-top. */
export function useScrollOwner() {
  return use(ScrollOwner);
}

type SurfaceProps = {
  /** Optional: one BottomBar. */
  bottom?: ReactNode;
  children: ReactNode;
  /** Media surfaces run content under both bars, edge to edge. */
  edgeToEdge?: boolean;
  label: string;
  /** Optional: one TopBar. */
  top?: ReactNode;
};

/** A screen: at most one top bar, one bottom bar and exactly one scroll owner. */
export function Surface({ bottom, children, edgeToEdge, label, top }: SurfaceProps) {
  const root = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);

  // Content padding follows the real bottom bar height (composer growth, safe area, keyboard).
  // Measured before first paint, then observed, so content never shifts on load.
  useLayoutEffect(() => {
    const bar = root.current?.querySelector<HTMLElement>(":scope > [data-bar='bottom']");
    if (!bar || !root.current) return;
    const element = root.current;
    const apply = (height: number) =>
      element.style.setProperty("--surface-bottom", `${Math.ceil(height)}px`);
    apply(bar.offsetHeight);
    const observer = new ResizeObserver(([entry]) =>
      apply(entry?.borderBoxSize[0]?.blockSize ?? 0),
    );
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  return (
    <ScrollOwner value={body}>
      <section
        aria-label={label}
        className={styles.surface}
        data-edge={edgeToEdge || undefined}
        data-scheme={edgeToEdge ? "dark" : undefined}
        ref={root}
      >
        {top}
        <div className={styles.body} data-scroll-owner ref={body}>
          {children}
        </div>
        {bottom}
      </section>
    </ScrollOwner>
  );
}
