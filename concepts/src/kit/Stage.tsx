import { type ReactNode, useRef } from "react";

import { useKey } from "@/gesture/hooks";
import type { MediaItem } from "@/media/catalogue";

import { Media } from "./Media";
import { useCurrentPane } from "./pane";
import { useSnapIndex } from "./snap";

import styles from "./Stage.module.css";

/** Slides either side of the current one that are rendered, so they are decoded before arrival. */
const PREFETCH = 2;

export type SlideRenderer = (item: MediaItem, state: { active: boolean }) => ReactNode;

const defaultSlide: SlideRenderer = (item, { active }) => (
  <Media active={active} fit="contain" item={item} quality="full" />
);

type StageProps = {
  /** "x" for a full-screen viewer; "y" inside a Pager space, which owns horizontal swipes. */
  axis?: "x" | "y";
  index: number;
  items: MediaItem[];
  /** Arrow keys step the stage; enable on the front-most surface only. */
  keyboard?: boolean;
  label: string;
  onIndexChange: (index: number) => void;
  /** Slide content; defaults to the full-resolution media, contained. Slides are size containers. */
  renderSlide?: SlideRenderer;
};

/** A media pager on a native scroll-snap container. Only the window around the index renders. */
export function Stage({
  axis = "x",
  index,
  items,
  keyboard = false,
  label,
  onIndexChange,
  renderSlide = defaultSlide,
}: StageProps) {
  const scroller = useRef<HTMLDivElement>(null);
  // Removing or restoring items re-places the track, so the index always shows its own item.
  const layoutKey = `${items.length}:${items[index]?.id}`;
  useSnapIndex({ axis, index, layoutKey, onIndexChange, scroller });
  const step = (delta: number) =>
    onIndexChange(Math.min(items.length - 1, Math.max(0, index + delta)));
  const current = useCurrentPane();
  const keys = keyboard && current;
  useKey(axis === "x" ? "ArrowLeft" : "ArrowUp", () => step(-1), keys);
  useKey(axis === "x" ? "ArrowRight" : "ArrowDown", () => step(1), keys);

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
          const active = position === index;
          return (
            <div
              aria-hidden={!active || undefined}
              aria-label={`${position + 1} of ${items.length}`}
              aria-roledescription="slide"
              className={styles.slide}
              data-active={active || undefined}
              key={item.id}
              role="group"
            >
              {Math.abs(position - index) <= PREFETCH &&
                renderSlide(item, { active: active && current })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
