import { type ReactNode, useRef, useState } from "react";

import { useKey } from "@/gesture/hooks";

import { useSnapIndex } from "./snap";

import styles from "./Pager.module.css";

export type PagerSpace = {
  content: ReactNode;
  id: string;
  title: string;
};

type PagerProps = {
  index: number;
  label: string;
  onIndexChange: (index: number) => void;
  spaces: PagerSpace[];
};

/**
 * The top-level space pager: edge-to-edge panes on a native horizontal scroll-snap container,
 * rubber-banding at the ends. It owns horizontal swipes; content inside a space never scrolls
 * horizontally (media steps vertically there). Spaces mount when first approached and stay.
 */
export function Pager({ index, label, onIndexChange, spaces }: PagerProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [visited, setVisited] = useState(() => new Set([index - 1, index, index + 1]));
  if (!visited.has(index - 1) || !visited.has(index) || !visited.has(index + 1)) {
    setVisited(new Set([...visited, index - 1, index, index + 1]));
  }

  useSnapIndex({ axis: "x", index, onIndexChange, scroller });
  useKey("[", () => onIndexChange(Math.max(0, index - 1)));
  useKey("]", () => onIndexChange(Math.min(spaces.length - 1, index + 1)));

  return (
    <div className={styles.pager}>
      <div aria-label={label} className={styles.track} ref={scroller} role="region">
        {spaces.map((space, position) => (
          <div
            aria-label={space.title}
            className={styles.pane}
            inert={position !== index || undefined}
            key={space.id}
            role="group"
          >
            {visited.has(position) && space.content}
          </div>
        ))}
      </div>
      <nav aria-label={`${label} Position`} className={styles.indicator}>
        <span aria-hidden="true" className={styles.thumb} />
        {spaces.map((space, position) => (
          <button
            aria-current={position === index || undefined}
            aria-label={space.title}
            className={styles.dot}
            key={space.id}
            onClick={() => onIndexChange(position)}
            title={space.title}
            type="button"
          />
        ))}
      </nav>
    </div>
  );
}
