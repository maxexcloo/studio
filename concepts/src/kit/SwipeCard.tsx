import { type ReactNode, type Ref, useImperativeHandle, useRef } from "react";

import { useDragSensor, useKey } from "@/gesture/hooks";

import { motion } from "./flip";
import { useCurrentPane } from "./pane";

import styles from "./SwipeCard.module.css";

export type SwipeDirection = "keep" | "pass";

export type SwipeCardHandle = {
  /** Throws the card as if swiped, e.g. from a Keep or Pass button. */
  swipe: (direction: SwipeDirection) => void;
};

type SwipeCardProps = {
  children: ReactNode;
  /** Arrow keys throw the card; enable on the front-most surface only. */
  keyboard?: boolean;
  label: string;
  /** Called after the card has left; render the next item and the card returns to rest. */
  onSwipe: (direction: SwipeDirection) => void;
  ref?: Ref<SwipeCardHandle>;
  /** The words shown while leaning each way, e.g. "Like" and "Skip". */
  stamps?: Record<SwipeDirection, string>;
};

const THROW_DISTANCE = 0.3;
const THROW_SPEED = 0.6;

/**
 * A card thrown right to keep or left to pass. Drag runs on the 120 Hz sensor (touch) or
 * coalesced pointer events (mouse); release past a third of the width or a quick flick throws.
 */
export function SwipeCard({
  children,
  keyboard = false,
  label,
  onSwipe,
  ref,
  stamps = { keep: "Keep", pass: "Pass" },
}: SwipeCardProps) {
  const zone = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const drag = useRef({ speed: 0, time: 0, x: 0, y: 0 });

  const place = (x: number, y: number) => {
    const element = card.current;
    if (!element) return;
    drag.current.x = x;
    drag.current.y = y;
    element.style.translate = `${x}px ${y}px`;
    element.style.rotate = `${x * 0.04}deg`;
    element.style.setProperty(
      "--lean",
      String(Math.max(-1, Math.min(1, x / element.offsetWidth / THROW_DISTANCE))),
    );
  };

  const settle = async (to: number) => {
    const element = card.current;
    if (!element) return;
    const timing =
      to === 0
        ? motion("--duration-base", "--ease-spring")
        : motion("--duration-fast", "--ease-exit");
    const { x, y } = drag.current;
    await element.animate(
      [
        { rotate: `${x * 0.04}deg`, translate: `${x}px ${y}px` },
        { rotate: `${to * 0.04}deg`, translate: `${to}px ${to === 0 ? 0 : y}px` },
      ],
      timing,
    ).finished;
    place(0, 0);
  };

  // The thrown card leaves, then the next item rises in at rest; the old one is never seen again.
  const swipe = async (direction: SwipeDirection) => {
    const element = card.current;
    if (!element) return;
    await settle((direction === "keep" ? 1.5 : -1.5) * element.offsetWidth);
    onSwipe(direction);
    element.animate(
      [
        { opacity: 0, scale: 0.94 },
        { opacity: 1, scale: 1 },
      ],
      motion("--duration-base", "--ease-spring"),
    );
  };

  useImperativeHandle(ref, () => ({ swipe: (direction) => void swipe(direction) }));
  const current = useCurrentPane();
  useKey("ArrowRight", () => void swipe("keep"), keyboard && current);
  useKey("ArrowLeft", () => void swipe("pass"), keyboard && current);

  useDragSensor(zone, {
    onEnd: () => {
      const width = card.current?.offsetWidth ?? 1;
      const { speed, x } = drag.current;
      if (Math.abs(x) > width * THROW_DISTANCE || Math.abs(speed) > THROW_SPEED) {
        void swipe((Math.abs(x) > width * THROW_DISTANCE ? x : speed) > 0 ? "keep" : "pass");
      } else {
        void settle(0);
      }
    },
    onMove: (dx, dy) => {
      const now = performance.now();
      const elapsed = Math.max(1, now - drag.current.time);
      drag.current.speed = dx / elapsed;
      drag.current.time = now;
      place(drag.current.x + dx, drag.current.y + dy);
    },
    onStart: () => {
      drag.current.time = performance.now();
      drag.current.speed = 0;
    },
  });

  return (
    <div aria-label={label} className={styles.zone} ref={zone} role="group">
      <div className={styles.card} ref={card}>
        {children}
        <span aria-hidden="true" className={styles.stamp} data-direction="keep">
          {stamps.keep}
        </span>
        <span aria-hidden="true" className={styles.stamp} data-direction="pass">
          {stamps.pass}
        </span>
      </div>
    </div>
  );
}
