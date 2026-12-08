import { ScrollArea, SegmentedControl, type SegmentedControlProps } from "@mantine/core";
import { useEffect, useRef } from "react";

import { useMotionDuration } from "./Appearance";

import classes from "./ScrollingSegments.module.css";

// Wide enough to clear the edge fade, so the chosen choice sits fully in view.
const margin = 28;

/**
 * A SegmentedControl that scrolls sideways when it is wider than its room: a fade at each edge
 * hiding choices, and the chosen one scrolled into view on open and on change. The ScrollArea
 * around the control scrolls, never the control itself: Mantine measures where its highlight
 * goes, and inside a scrolled control it would land off by the scroll and clip. `className`
 * styles the area.
 */
export function ScrollingSegments({ className, value, ...props }: SegmentedControlProps) {
  const motion = useMotionDuration();
  const viewport = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    const element = viewport.current;
    const chosen = element?.querySelector("[data-active]");
    if (!element || !chosen) return;
    const box = element.getBoundingClientRect();
    const target = chosen.getBoundingClientRect();
    const offset =
      target.left < box.left + margin
        ? target.left - box.left - margin
        : target.right > box.right - margin
          ? target.right - box.right + margin
          : 0;
    const still = !opened.current || !motion;
    opened.current = true;
    if (offset) element.scrollBy({ left: offset, behavior: still ? "instant" : "smooth" });
  }, [value, motion]);
  return (
    <ScrollArea
      className={`${classes.strip} ${className ?? ""}`}
      classNames={{ viewport: classes.viewport }}
      scrollbars="x"
      scrollFade="x"
      scrollFadeSize="1.5rem"
      viewportRef={viewport}
    >
      <SegmentedControl value={value} {...props} />
    </ScrollArea>
  );
}
