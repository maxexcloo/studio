import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { useSnapDismiss } from "@/gesture/hooks";
import { snapTo } from "@/gesture/snapDismiss";

type PresentedOptions = {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  /** Runs before first paint once mounted: scroll the container to its resting offset. */
  onPresent: (scroller: HTMLDivElement, content: HTMLDivElement) => void;
};

/**
 * Shared lifecycle for overlays on a dismissible snap container (Sheet, Viewer): stays mounted
 * while closing, scrolls away to close, and reports closed only once the content has left.
 */
export function usePresentedSnap({ isOpen, onOpenChange, onPresent }: PresentedOptions) {
  const [present, setPresent] = useState(isOpen);
  if (isOpen && !present) setPresent(true);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const presented = useEffectEvent(onPresent);
  useSnapDismiss(
    scroller,
    content,
    () => {
      setPresent(false);
      onOpenChange(false);
    },
    present,
  );

  const close = () => {
    if (scroller.current) snapTo(scroller.current, 0);
  };

  useLayoutEffect(() => {
    if (!present || !scroller.current || !content.current) return;
    presented(scroller.current, content.current);
  }, [present]);

  useEffect(() => {
    if (!isOpen && present) close();
  }, [isOpen, present]);

  return { close, content, present, scroller };
}
