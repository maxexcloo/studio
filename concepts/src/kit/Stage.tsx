import { useRef } from "react";

import { useKey } from "@/gesture/hooks";
import type { MediaItem } from "@/media/catalogue";

import { Media } from "./Media";
import { useSnapIndex } from "./snap";

import styles from "./Stage.module.css";

/** Slides either side of the current one that are rendered, so they are decoded before arrival. */
const PREFETCH = 2;

type StageProps = {
  /** "x" for a full-screen viewer; "y" inside a Pager space, which owns horizontal swipes. */
  axis?: "x" | "y";
  index: number;
  items: MediaItem[];
  /** Arrow keys step the stage; enable on the front-most surface only. */
  keyboard?: boolean;
  label: string;
  onIndexChange: (index: number) => void;
};

/** A media pager on a native scroll-snap container. Only the window around the index renders. */
export function Stage({
  axis = "x",
  index,
  items,
  keyboard = false,
  label,
  onIndexChange,
}: StageProps) {
  const scroller = useRef<HTMLDivElement>(null);
  useSnapIndex({ axis, index, onIndexChange, scroller });
  const step = (delta: number) =>
    onIndexChange(Math.min(items.length - 1, Math.max(0, index + delta)));
  useKey(axis === "x" ? "ArrowLeft" : "ArrowUp", () => step(-1), keyboard);
  useKey(axis === "x" ? "ArrowRight" : "ArrowDown", () => step(1), keyboard);

  return (
    <div className={styles.stage}>
      <div
        aria-label={label}
        aria-roledescription="carousel"
        className={styles.track}
        data-axis={axis}
        ref={scroller}
        role="region"
      >
        {items.map((item, position) => {
          const near = Math.abs(position - index) <= PREFETCH;
          return (
            <div
              aria-hidden={position !== index || undefined}
              aria-label={`${position + 1} of ${items.length}`}
              aria-roledescription="slide"
              className={styles.slide}
              key={item.id}
              role="group"
            >
              {near && (
                <Media active={position === index} fit="contain" item={item} quality="full" />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
