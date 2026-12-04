import { createContext, type ReactNode, type RefObject, use, useLayoutEffect, useRef } from "react";

import { SchemeContext } from "./scheme";

import styles from "./Surface.module.css";

const ScrollOwner = createContext<RefObject<HTMLDivElement | null> | null>(null);

/**
 * The enclosing Surface's single vertical scroller, for virtualised content, scroll position
 * and scroll-to-top. Null outside a Surface.
 */
export function useScrollOwner() {
  return use(ScrollOwner);
}

type SurfaceProps = {
  /** Optional: one BottomBar. */
  bottom?: ReactNode;
  children: ReactNode;
  /** Media surfaces run content under both bars, edge to edge, in the dark scheme. */
  edgeToEdge?: boolean;
  label: string;
  /** Optional: one TopBar. */
  top?: ReactNode;
};

/** A screen: at most one top bar, one bottom bar and exactly one scroll owner. */
export function Surface({ bottom, children, edgeToEdge, label, top }: SurfaceProps) {
  const root = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);

  // Content padding follows the real bottom bar height (safe area, keyboard, multi-line input).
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

  const scheme = edgeToEdge ? "dark" : undefined;
  return (
    <ScrollOwner value={body}>
      <SchemeContext value={scheme}>
        <section
          aria-label={label}
          className={styles.surface}
          data-edge={edgeToEdge || undefined}
          data-scheme={scheme}
          ref={root}
        >
          {top}
          <div className={styles.body} ref={body}>
            {children}
          </div>
          {bottom}
        </section>
      </SchemeContext>
    </ScrollOwner>
  );
}
