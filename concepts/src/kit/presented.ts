import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { useSnapDismiss } from "@/gesture/hooks";
import { snapTo } from "@/gesture/snapDismiss";

type PresentedOptions = {
  /** A custom exit (such as a shared-element return); without one, the content scrolls away. */
  exit?: () => Promise<unknown> | undefined;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  /** Runs before first paint once mounted: scroll the container to its resting offset. */
  onPresent: (scroller: HTMLDivElement, content: HTMLDivElement) => void;
};

/**
 * Shared lifecycle for overlays on a dismissible snap container (Sheet, Viewer): stays mounted
 * while closing, scrolls away to close, and reports closed only once the content has left.
 */
export function usePresentedSnap({ exit, isOpen, onOpenChange, onPresent }: PresentedOptions) {
  const [present, setPresent] = useState(isOpen);
  if (isOpen && !present) setPresent(true);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const presented = useEffectEvent(onPresent);
  const exiting = useEffectEvent(() => exit?.());
  const finish = () => {
    setPresent(false);
    onOpenChange(false);
  };
  useSnapDismiss(scroller, content, finish, present);

  const close = () => {
    const animation = exiting();
    if (animation) void animation.then(finish);
    else if (scroller.current) snapTo(scroller.current, 0);
  };

  useLayoutEffect(() => {
    if (!present || !scroller.current || !content.current) return;
    presented(scroller.current, content.current);
  }, [present]);

  const closeFromParent = useEffectEvent(close);
  useEffect(() => {
    if (!isOpen && present) closeFromParent();
  }, [isOpen, present]);

  return { close, content, present, scroller };
}
