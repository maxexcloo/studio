// A drag card: throw it up or down, or use the arrow keys while its space is shown. Pointer events
// move it with a CSS transform; the stamps sit on the stage behind the card, so they stay put
// while it moves.
import { type PointerEvent, useEffect, useEffectEvent, useRef } from "react";

import type { ThrowCardProps } from "./types";

const DISTANCE = 120;
/** Pixels per millisecond that count as a throw however short the drag. */
const SPEED = 0.7;
const FLING = "transform 220ms cubic-bezier(0.4,0,1,1)";
/** Legacy's release easing: settles without overshoot. */
const SETTLE = "transform 260ms cubic-bezier(0,0,0.58,1), opacity 260ms";

const stamp =
  "pointer-events-none absolute left-1/2 z-10 -translate-x-1/2 rounded-md border-4 px-3 py-1 text-2xl font-bold tracking-wide uppercase opacity-0";

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (value: number) => Math.min(1, Math.max(0, value));

export function ThrowCard({ children, keyboard, onThrow, stamps }: ThrowCardProps) {
  const card = useRef<HTMLDivElement>(null);
  const up = useRef<HTMLSpanElement>(null);
  const down = useRef<HTMLSpanElement>(null);
  const drag = useRef<{ start: number; time: number; velocity: number; y: number } | null>(null);

  /** Places the card and fades the stamps for an offset, with an optional transition. */
  const place = (y: number, transition = "none") => {
    const parts = [card.current, up.current, down.current];
    for (const part of parts) if (part) part.style.transition = reduced() ? "none" : transition;
    if (card.current)
      card.current.style.transform = `translateY(${y}px) rotate(${(y / 600) * 6}deg)`;
    if (up.current) up.current.style.opacity = String(clamp((-y - 20) / (DISTANCE - 20)));
    if (down.current) down.current.style.opacity = String(clamp((y - 20) / (DISTANCE - 20)));
  };

  const fling = (direction: "down" | "up") => {
    place(direction === "up" ? -1400 : 1400, FLING);
    const done = () => {
      onThrow(direction);
      place(0);
    };
    if (reduced() || !card.current) return done();
    card.current.addEventListener("transitionend", done, { once: true });
  };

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

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { start: event.clientY, time: event.timeStamp, velocity: 0, y: 0 };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state) return;
    const y = event.clientY - state.start;
    const elapsed = event.timeStamp - state.time;
    if (elapsed > 0) state.velocity = (y - state.y) / elapsed;
    state.y = y;
    state.time = event.timeStamp;
    place(y);
  };
  const onPointerUp = () => {
    const state = drag.current;
    drag.current = null;
    if (!state) return;
    if (state.y < -DISTANCE || state.velocity < -SPEED) fling("up");
    else if (state.y > DISTANCE || state.velocity > SPEED) fling("down");
    else place(0, SETTLE);
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <span ref={up} className={`${stamp} top-8 border-stamp-keep text-stamp-keep`}>
        {stamps.up}
      </span>
      <span ref={down} className={`${stamp} bottom-24 border-stamp-pass text-stamp-pass`}>
        {stamps.down}
      </span>
      <div
        ref={card}
        className="flex min-h-0 flex-1 cursor-grab touch-pan-x flex-col select-none active:cursor-grabbing"
        onPointerCancel={onPointerUp}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      >
        {children}
      </div>
    </div>
  );
}
