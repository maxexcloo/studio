import { type MouseEvent, type ReactNode, type Ref, useImperativeHandle, useRef } from "react";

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
  /**
   * "y" throws up to keep and down to pass: use it inside a Pager space, whose horizontal swipes
   * belong to the Pager. "x" throws right to keep and left to pass.
   */
  axis?: "x" | "y";
  children: ReactNode;
  /** Arrow keys throw the card; they act only while its space is current. */
  keyboard?: boolean;
  label: string;
  /** Called after the card has left; render the next item and the card returns to rest. */
  onSwipe: (direction: SwipeDirection) => void;
  ref?: Ref<SwipeCardHandle>;
  /** The words shown while leaning each way, e.g. "Pick" and "Neither". */
  stamps?: Record<SwipeDirection, string>;
};

const THROW_DISTANCE = 0.3;
const THROW_SPEED = 0.6;
/** Movement below this is a tap, passed through to the card's content. */
const TAP_SLOP = 6;

/**
 * A card thrown to keep or pass. Drag runs on the 120 Hz sensor (touch) or coalesced pointer
 * events (mouse) and captures the gesture, so nothing behind it scrolls mid-throw; release past
 * a third of the card or a quick flick throws. Taps reach the controls on the card.
 */
export function SwipeCard({
  axis = "x",
  children,
  keyboard = false,
  label,
  onSwipe,
  ref,
  stamps = { keep: "Keep", pass: "Pass" },
}: SwipeCardProps) {
  const zone = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const drag = useRef({ moved: false, speed: 0, time: 0, x: 0, y: 0 });
  // Distance towards "keep" along the throw axis: right, or up.
  const along = (x: number, y: number) => (axis === "x" ? x : -y);
  const size = () => (axis === "x" ? card.current?.offsetWidth : card.current?.offsetHeight) || 1;

  const place = (x: number, y: number) => {
    const element = card.current;
    if (!element) return;
    drag.current.x = x;
    drag.current.y = y;
    element.style.translate = `${x}px ${y}px`;
    element.style.rotate = axis === "x" ? `${x * 0.04}deg` : "";
    const lean = along(x, y) / size() / THROW_DISTANCE;
    element.style.setProperty("--lean", String(Math.max(-1, Math.min(1, lean))));
  };

  const settle = async (to: { x: number; y: number }, exit: boolean) => {
    const element = card.current;
    if (!element) return;
    const timing = exit
      ? motion("--duration-fast", "--ease-exit")
      : motion("--duration-base", "--ease-spring");
    const { x, y } = drag.current;
    const turn = (value: number) => (axis === "x" ? `${value * 0.04}deg` : "0deg");
    await element.animate(
      [
        { rotate: turn(x), translate: `${x}px ${y}px` },
        { rotate: turn(to.x), translate: `${to.x}px ${to.y}px` },
      ],
      timing,
    ).finished;
    place(0, 0);
  };

  // The thrown card leaves, then the next item rises in at rest; the old one is never seen again.
  const swipe = async (direction: SwipeDirection) => {
    const element = card.current;
    if (!element) return;
    const distance = (direction === "keep" ? 1.5 : -1.5) * size();
    const { x, y } = drag.current;
    await settle(axis === "x" ? { x: distance, y } : { x, y: -distance }, true);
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
  const keys = keyboard && current;
  useKey(axis === "x" ? "ArrowRight" : "ArrowUp", () => void swipe("keep"), keys);
  useKey(axis === "x" ? "ArrowLeft" : "ArrowDown", () => void swipe("pass"), keys);

  useDragSensor(
    zone,
    {
      onEnd: () => {
        const { speed, x, y } = drag.current;
        const distance = along(x, y);
        if (Math.abs(distance) > size() * THROW_DISTANCE || Math.abs(speed) > THROW_SPEED) {
          void swipe(
            (Math.abs(distance) > size() * THROW_DISTANCE ? distance : speed) > 0 ? "keep" : "pass",
          );
        } else {
          void settle({ x: 0, y: 0 }, false);
        }
      },
      onMove: (dx, dy) => {
        const now = performance.now();
        drag.current.speed = along(dx, dy) / Math.max(1, now - drag.current.time);
        drag.current.time = now;
        const { x, y } = drag.current;
        if (Math.hypot(x + dx, y + dy) > TAP_SLOP) drag.current.moved = true;
        place(x + dx, y + dy);
      },
      onStart: () => {
        drag.current.time = performance.now();
        drag.current.speed = 0;
        drag.current.moved = false;
      },
    },
    "auto",
    axis,
  );

  // The sensor sits over the card, so a tap lands on it; hand the tap to what lies beneath.
  const onClick = (event: MouseEvent) => {
    const element = card.current;
    if (!element || drag.current.moved || element.contains(event.target as Node)) return;
    const sensor = zone.current?.querySelector<HTMLElement>("[data-sensor]");
    element.style.pointerEvents = "auto";
    if (sensor) sensor.style.pointerEvents = "none";
    const target = document.elementFromPoint(event.clientX, event.clientY);
    element.style.pointerEvents = "";
    if (sensor) sensor.style.pointerEvents = "";
    if (target instanceof HTMLElement && element.contains(target)) target.click();
  };

  return (
    <div aria-label={label} className={styles.zone} onClick={onClick} ref={zone} role="group">
      <div className={styles.card} data-axis={axis} ref={card}>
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
