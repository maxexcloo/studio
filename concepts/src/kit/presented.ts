import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { useSnapDismiss } from "@/gesture/hooks";
import { snapTo } from "@/gesture/snapDismiss";

import { motion } from "./flip";

type Resting = {
  /** Scroll from the closed position up to the offset, rather than appear there. */
  animate: boolean;
  offset: number;
};

type PresentedOptions = {
  /** A custom exit (such as a shared-element return); without one, the content scrolls away. */
  exit?: () => Promise<unknown> | undefined;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  /** Runs before first paint whenever it opens: where the content rests (and any entrance). */
  onPresent: (scroller: HTMLDivElement, content: HTMLDivElement) => Resting;
};

/**
 * Shared lifecycle for overlays on a dismissible snap container (Sheet, Viewer): stays mounted
 * while closing, scrolls away to close, and reports closed only once the content has left.
 * Opening again mid-close turns it around; a close always completes, even if it began before
 * the content ever came into view.
 */
export function usePresentedSnap({ exit, isOpen, onOpenChange, onPresent }: PresentedOptions) {
  const [present, setPresent] = useState(isOpen);
  if (isOpen && !present) setPresent(true);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const closing = useRef(false);
  const timers = useRef({ frame: 0, fallback: 0 });
  const presented = useEffectEvent(onPresent);
  const exiting = useEffectEvent(() => exit?.());

  const finish = () => {
    if (!closing.current) return;
    closing.current = false;
    window.clearTimeout(timers.current.fallback);
    setPresent(false);
    onOpenChange(false);
  };
  useSnapDismiss(
    scroller,
    content,
    () => {
      closing.current = true;
      finish();
    },
    present,
  );

  const open = () => {
    const element = scroller.current;
    if (!element || !content.current) return;
    closing.current = false;
    cancelAnimationFrame(timers.current.frame);
    window.clearTimeout(timers.current.fallback);
    const { animate, offset } = presented(element, content.current);
    if (!animate) return snapTo(element, offset, { animate: false });
    if (element.scrollTop > offset) element.scrollTop = 0;
    // Next frame, so the scroll animates from the position the browser has just laid out.
    timers.current.frame = requestAnimationFrame(() => {
      if (!closing.current) snapTo(element, offset);
    });
  };

  const close = () => {
    if (closing.current) return;
    closing.current = true;
    cancelAnimationFrame(timers.current.frame);
    const animation = exiting();
    if (animation) {
      void animation.then(finish);
      return;
    }
    const element = scroller.current;
    if (!element || element.scrollTop <= 1) return finish();
    snapTo(element, 0);
    // The dismiss observer reports the usual case; this covers a close before anything showed.
    timers.current.fallback = window.setTimeout(finish, motion("--duration-slow").duration + 400);
  };

  useLayoutEffect(() => {
    if (present) open();
  }, [present]);

  const toggle = useEffectEvent(() => {
    if (!isOpen && present) close();
    else if (isOpen && present && closing.current) open();
  });
  useEffect(() => toggle(), [isOpen, present]);

  useEffect(
    () => () => {
      cancelAnimationFrame(timers.current.frame);
      window.clearTimeout(timers.current.fallback);
    },
    [],
  );

  return { close, content, present, scroller };
}
