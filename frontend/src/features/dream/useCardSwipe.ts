import { type PointerEvent, type RefObject, useEffect, useRef } from "react";

import { easing } from "../../theme";
import { useMotionDuration } from "../../ui/Appearance";

/** A verdict swipe: left Pass, right Accept, up Like. */
export type Direction = "left" | "right" | "up";
/** Flies the card out in a direction; resolves once it has left. */
export type Fly = (direction: Direction) => Promise<void>;

const clamp = (value: number) => Math.max(0, Math.min(1, value));
// A flick this fast (px/ms) decides even below the distance threshold.
const flick = 0.6;
// A press that moves less than this stays a tap.
const tapDistance = 8;
// A pull this far counts.
const pullDistance = 80;
// A released card leaves within these times (ms), at the finger's speed where they allow.
const releaseTimes = { min: 80, max: 200 };

/**
 * The top card follows a finger or pointer, tilting with the drag while motion is on, and stamps
 * the verdict it would give. Past a third of its width sideways, or a fifth of its height up, or a
 * flick, it flies out and `onSwipe` judges it; short of that it springs back. A pull down, or up
 * with the media alone, calls `onPull`. Presses on controls, the thumbnail strip, a zoomed picture
 * or a second finger (a pinch) are left alone. The stage under the card reveals the next one as the drag goes. Buttons and keys
 * fly it out the same way through `fly`. With motion off it decides without animating.
 */
export function useCardSwipe({
  enabled,
  bare,
  onSwipe,
  onPull,
  fly,
}: {
  enabled: boolean;
  /** Media alone, where up pulls as down does instead of giving a verdict. */
  bare: boolean;
  onSwipe: (direction: Direction) => boolean;
  onPull: (direction: "up" | "down") => void;
  fly: RefObject<Fly | null>;
}) {
  const card = useRef<HTMLDivElement>(null);
  const duration = useMotionDuration();
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    dx: number;
    dy: number;
    t: number;
    vx: number;
    vy: number;
    moved: boolean;
  } | null>(null);
  const leaving = useRef(false);
  const dragged = useRef(false);

  function lean(dx: number, dy: number): Direction | "down" {
    if (Math.abs(dy) > Math.abs(dx)) return dy < 0 ? "up" : "down";
    return dx < 0 ? "left" : "right";
  }
  function place(dx: number, dy: number) {
    const element = card.current;
    if (!element) return;
    const width = element.offsetWidth || 1;
    const height = element.offsetHeight || 1;
    const leaning = lean(dx, dy);
    const pull = leaning === "down" || (bare && leaning === "up");
    const toward = pull ? "down" : leaning;
    // A pull moves the card a little and tilts nothing; it stamps no verdict.
    const y = pull ? (Math.sign(dy) * Math.min(Math.abs(dy), pullDistance * 1.5)) / 3 : dy;
    element.style.transform = `translate3d(${pull ? 0 : dx}px, ${y}px, 0) rotate(${duration && !pull ? (dx / width) * 14 : 0}deg)`;
    const amount = {
      left: clamp(-dx / (width / 3)),
      right: clamp(dx / (width / 3)),
      up: clamp(-dy / (height / 5)),
    };
    for (const direction of ["left", "right", "up"] as const)
      element.style.setProperty(
        `--dream-${direction}`,
        String(toward === direction ? amount[direction] : 0),
      );
    element.parentElement?.style.setProperty(
      "--dream-reveal",
      String(toward === "down" ? 0 : clamp(Math.hypot(dx, dy) / (width * 0.4))),
    );
  }
  function settle() {
    const element = card.current;
    if (!element) return;
    element.style.transition = `transform ${duration}ms ${easing.enter}`;
    delete element.dataset.dragging;
    place(0, 0);
    element.style.transform = "";
  }
  function out(direction: Direction) {
    const element = card.current;
    if (!element || leaving.current) return Promise.resolve();
    leaving.current = true;
    element.parentElement?.style.setProperty("--dream-reveal", "1");
    if (!duration) return Promise.resolve();
    const from = drag.current;
    const vertical = direction === "up";
    const x = vertical ? (from?.dx ?? 0) : (direction === "right" ? 1 : -1) * window.innerWidth;
    const y = vertical ? -window.innerHeight : (from?.dy ?? 0) + 40;
    // A released drag carries on at the finger's speed; buttons and keys accelerate the card away.
    let time = duration;
    let curve: string = easing.exit;
    if (from) {
      const remaining = vertical ? Math.abs(y - from.dy) : Math.abs(x - from.dx);
      const speed = Math.abs(vertical ? from.vy : from.vx);
      time = Math.round(
        Math.min(releaseTimes.max, Math.max(releaseTimes.min, remaining / 0.58 / speed)),
      );
      curve = easing.release;
    }
    element.style.transition = `transform ${time}ms ${curve}, opacity ${time}ms ${curve}`;
    delete element.dataset.dragging;
    element.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${vertical ? 0 : (x / (element.offsetWidth || 1)) * 14}deg)`;
    element.style.setProperty(`--dream-${direction}`, "1");
    element.style.opacity = "0";
    return new Promise<void>((resolve) => {
      const finish = (event?: TransitionEvent) => {
        if (event && (event.target !== element || event.propertyName !== "transform")) return;
        clearTimeout(timer);
        element.removeEventListener("transitionend", finish);
        resolve();
      };
      // transitionend may not fire if the card is hidden or the transition is skipped.
      const timer = setTimeout(finish, time + 50);
      element.addEventListener("transitionend", finish);
    });
  }
  useEffect(() => {
    if (!enabled) return;
    fly.current = out;
    return () => {
      if (fly.current === out) fly.current = null;
    };
  });

  return {
    ref: card,
    handlers: {
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (!enabled || leaving.current || event.button !== 0) return;
        // A second finger is a pinch: the card settles and the picture zooms.
        if (drag.current && drag.current.id !== event.pointerId) {
          drag.current = null;
          return settle();
        }
        dragged.current = false;
        const pressed = event.target as HTMLElement;
        // A zoomable picture is itself a button, and swipes like any other media.
        const control = pressed.closest("button, a, input, [role='tab']");
        if (
          (control &&
            !(control.closest("[data-zoom-mode]") && !control.closest("[data-zoom-controls]"))) ||
          pressed.closest("[data-zoomed], [data-no-swipe]")
        )
          return;
        drag.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          dx: 0,
          dy: 0,
          t: event.timeStamp,
          vx: 0,
          vy: 0,
          moved: false,
        };
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const current = drag.current;
        if (!current || current.id !== event.pointerId) return;
        const dx = event.clientX - current.x;
        const dy = event.clientY - current.y;
        if (!current.moved) {
          if (Math.hypot(dx, dy) < tapDistance) return;
          current.moved = true;
          // Captured where pressed, so the media beneath still sees the press through.
          (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
          event.currentTarget.style.transition = "none";
          event.currentTarget.dataset.dragging = "";
        }
        const elapsed = Math.max(1, event.timeStamp - current.t);
        drag.current = {
          ...current,
          dx,
          dy,
          t: event.timeStamp,
          vx: (dx - current.dx) / elapsed,
          vy: (dy - current.dy) / elapsed,
        };
        place(dx, dy);
      },
      onPointerUp(event: PointerEvent<HTMLDivElement>) {
        const current = drag.current;
        if (!current || current.id !== event.pointerId) return;
        if (!current.moved) {
          drag.current = null;
          return;
        }
        dragged.current = true;
        const { dx, dy, vx, vy } = current;
        const width = event.currentTarget.offsetWidth;
        const height = event.currentTarget.offsetHeight;
        const direction = lean(dx, dy);
        if (direction === "down" || (bare && direction === "up")) {
          drag.current = null;
          settle();
          if (Math.abs(dy) > pullDistance) onPull(direction);
          return;
        }
        const vertical = direction === "up";
        const distance = vertical ? -dy : Math.abs(dx);
        const threshold = vertical ? height / 5 : width / 3;
        const speed = vertical ? -vy : direction === "left" ? -vx : vx;
        if (distance < threshold && !(speed > flick && distance > 40)) {
          drag.current = null;
          return settle();
        }
        if (!onSwipe(direction)) settle();
        drag.current = null;
      },
      onPointerCancel() {
        if (!drag.current) return;
        drag.current = null;
        settle();
      },
      // The click a drag's release may send is not a tap.
      onClickCapture(event: React.MouseEvent) {
        if (!dragged.current || event.detail === 0) return;
        dragged.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
    },
    /** Readies the swipe for a new top card. */
    reset() {
      leaving.current = false;
      drag.current = null;
      card.current?.parentElement?.style.setProperty("--dream-reveal", "0");
    },
  };
}
