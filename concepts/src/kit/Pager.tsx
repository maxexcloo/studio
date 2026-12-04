import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { useKey } from "@/gesture/hooks";

import { attachPagerInput } from "./pagerInput";
import { PaneContext } from "./pane";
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
  // Mounted spaces are remembered by id, so adding or removing spaces never remounts others.
  const near = [index - 1, index, index + 1].flatMap((position) => spaces[position]?.id ?? []);
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set(near));
  if (near.some((id) => !visited.has(id))) setVisited(new Set([...visited, ...near]));

  const layoutKey = `${spaces.length}:${spaces[index]?.id}`;
  useSnapIndex({ axis: "x", index, layoutKey, onIndexChange, scroller });
  const step = (delta: number) =>
    onIndexChange(Math.min(spaces.length - 1, Math.max(0, index + delta)));
  useKey("ArrowLeft", () => step(-1));
  useKey("ArrowRight", () => step(1));
  useKey("[", () => step(-1));
  useKey("]", () => step(1));

  const currentIndex = useEffectEvent(() => index);
  const changed = useEffectEvent(onIndexChange);
  useEffect(() => {
    if (!scroller.current) return;
    return attachPagerInput({
      current: () => currentIndex(),
      onIndexChange: (next) => changed(next),
      track: scroller.current,
    });
  }, []);

  return (
    <div className={styles.pager} data-single={spaces.length === 1 || undefined}>
      <div aria-label={label} className={styles.track} ref={scroller} role="region">
        {spaces.map((space, position) => (
          <div
            aria-label={space.title}
            className={styles.pane}
            inert={position !== index || undefined}
            key={space.id}
            role="group"
          >
            <PaneContext value={position === index}>
              {visited.has(space.id) && space.content}
            </PaneContext>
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
