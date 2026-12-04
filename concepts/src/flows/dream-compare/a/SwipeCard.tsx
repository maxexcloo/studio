import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";

import { Icon, type IconName } from "@/kit";

import styles from "./SwipeCard.module.css";

type Direction = "down" | "up";

type SwipeCardProps = {
  children: ReactNode;
  /** Labels revealed behind the card as it leaves: up first, then down. */
  hints: Record<Direction, { icon: IconName; label: string }>;
  label: string;
  onSwipe: (direction: Direction) => void;
};

/**
 * A card on a native vertical scroll-snap track with three stops: thrown down, resting and thrown
 * up. The compositor tracks the finger with native momentum; the tilt and the revealed labels are
 * scroll-driven animations, so nothing runs on the main thread during the swipe. The card counts
 * as thrown once it has fully left the track. Key it by card so each card starts at rest.
 */
export function SwipeCard({ children, hints, label, onSwipe }: SwipeCardProps) {
  const track = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const swiped = useRef(onSwipe);
  useLayoutEffect(() => {
    swiped.current = onSwipe;
  });

  useLayoutEffect(() => {
    if (track.current && card.current) track.current.scrollTop = card.current.offsetTop;
  }, []);

  useEffect(() => {
    const root = track.current;
    const element = card.current;
    if (!root || !element) return;
    let shown = false;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (entry.isIntersecting) shown = true;
        else if (shown) {
          const top = entry.rootBounds?.top ?? 0;
          swiped.current(entry.boundingClientRect.top < top ? "up" : "down");
        }
      },
      { root, rootMargin: "-1px", threshold: 0 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div aria-label={label} className={styles.track} ref={track} role="group">
      <div aria-hidden="true" className={styles.zone} data-zone="down">
        <Icon name={hints.down.icon} />
        {hints.down.label}
      </div>
      <div className={styles.card} ref={card}>
        {children}
      </div>
      <div aria-hidden="true" className={styles.zone} data-zone="up">
        <Icon name={hints.up.icon} />
        {hints.up.label}
      </div>
    </div>
  );
}
