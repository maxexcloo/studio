// A Motion drag card: throw it up or down, or use the arrow keys while its space is shown. The
// stamps sit on the stage behind the card, so they stay put while it moves.
import { animate, motion, useMotionValue, useTransform } from "motion/react";
import { useEffect, useEffectEvent } from "react";

import type { ThrowCardProps } from "./types";

const DISTANCE = 120;
const SPEED = 700;

const stamp =
  "pointer-events-none absolute left-1/2 z-10 -translate-x-1/2 rounded-md border-4 px-3 py-1 text-2xl font-bold tracking-wide uppercase";

export function ThrowCard({ children, keyboard, onThrow, stamps }: ThrowCardProps) {
  const y = useMotionValue(0);
  const rotate = useTransform(y, [-600, 600], [-6, 6]);
  const up = useTransform(y, [-DISTANCE, -20], [1, 0]);
  const down = useTransform(y, [20, DISTANCE], [0, 1]);
  const fling = (direction: "down" | "up") =>
    void animate(y, direction === "up" ? -1400 : 1400, {
      duration: 0.22,
      ease: [0.4, 0, 1, 1],
    }).then(() => {
      onThrow(direction);
      y.jump(0);
    });
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.target instanceof HTMLElement && event.target.closest("input,textarea,[role=menu]"))
      return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    fling(event.key === "ArrowUp" ? "up" : "down");
  });

  useEffect(() => {
    if (!keyboard) return;
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [keyboard]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <motion.span
        className={`${stamp} top-8 border-stamp-keep text-stamp-keep`}
        style={{ opacity: up }}
      >
        {stamps.up}
      </motion.span>
      <motion.span
        className={`${stamp} bottom-24 border-stamp-pass text-stamp-pass`}
        style={{ opacity: down }}
      >
        {stamps.down}
      </motion.span>
      <motion.div
        className="flex min-h-0 flex-1 cursor-grab touch-pan-x flex-col active:cursor-grabbing"
        drag="y"
        dragElastic={0.9}
        dragSnapToOrigin
        dragTransition={{ bounceDamping: 40, bounceStiffness: 400 }}
        onDragEnd={(_, { offset, velocity }) => {
          if (offset.y < -DISTANCE || velocity.y < -SPEED) fling("up");
          else if (offset.y > DISTANCE || velocity.y > SPEED) fling("down");
        }}
        style={{ rotate, y }}
      >
        {children}
      </motion.div>
    </div>
  );
}
