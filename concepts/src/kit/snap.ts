import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";

import { snapTo } from "@/gesture/snapDismiss";

type Axis = "x" | "y";

type SnapIndexOptions = {
  axis: Axis;
  index: number;
  /** Changes whenever the panes change (count or the item at the index). */
  layoutKey?: string;
  onIndexChange: (index: number) => void;
  scroller: RefObject<HTMLElement | null>;
};

function paneSize(element: HTMLElement, axis: Axis) {
  const pane = element.firstElementChild as HTMLElement | null;
  return (axis === "x" ? pane?.offsetWidth : pane?.offsetHeight) || 1;
}

function place(element: HTMLElement, axis: Axis, index: number, animate: boolean) {
  snapTo(element, index * paneSize(element, axis), { animate, axis });
}

/**
 * Binds a controlled index to a native scroll-snap container whose children are equal panes.
 * Writes the fractional position to `--snap-position` on the scroller's parent for indicators.
 */
export function useSnapIndex({
  axis,
  index,
  layoutKey,
  onIndexChange,
  scroller,
}: SnapIndexOptions) {
  const current = useRef(index);
  const changed = useEffectEvent(onIndexChange);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const onScroll = () => {
      const position =
        (axis === "x" ? element.scrollLeft : element.scrollTop) / paneSize(element, axis);
      element.parentElement?.style.setProperty("--snap-position", position.toFixed(3));
      const rounded = Math.round(position);
      if (rounded === current.current) return;
      current.current = rounded;
      changed(rounded);
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    // Keep the current pane in place through rotation and window resizes.
    const observer = new ResizeObserver(() => place(element, axis, current.current, false));
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [scroller, axis]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const first = element.parentElement?.style.getPropertyValue("--snap-position") === "";
    if (!first && index === current.current) return;
    current.current = index;
    element.parentElement?.style.setProperty("--snap-position", String(index));
    place(element, axis, index, !first);
  }, [scroller, axis, index]);

  // Items were added or removed around an unchanged index: snap back to its own pane at once.
  // When the index itself moved (a swipe), the browser is already there; re-placing would cut
  // the momentum short and skip panes.
  const placed = useRef(index);
  const replace = useEffectEvent(() => {
    const moved = placed.current !== index;
    placed.current = index;
    if (!moved && scroller.current) place(scroller.current, axis, index, false);
  });
  useLayoutEffect(() => replace(), [layoutKey]);
}
