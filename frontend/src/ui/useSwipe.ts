import { type MouseEvent, type PointerEvent, useRef } from "react";

export type SwipeDirection = "left" | "right" | "up" | "down";

/** Media can follow a finger, then settle on release. */
export type SwipeGesture = {
  start?(): void;
  move(dx: number, dy: number): void;
  release(direction?: SwipeDirection): void;
};

export type SwipeDrag = {
  dx: number;
  dy: number;
  vx: number;
  vy: number;
};

type Press = SwipeDrag & {
  id: number;
  x: number;
  y: number;
  target: EventTarget;
  at: number;
  lastAt: number;
  axis?: "x" | "y";
  moved: boolean;
  navigates: boolean;
};

type Options = {
  gesture?: SwipeGesture;
  canNavigate?: () => boolean;
  mouse?: boolean;
  slop?: number;
  canStart?: (event: PointerEvent) => boolean;
  onDrag?: (drag: SwipeDrag, first: boolean, event: PointerEvent<HTMLElement>) => void;
  onRelease?: (press: Press, event: PointerEvent<HTMLElement>) => void;
  onCancel?: () => void;
};

function direction(
  dx: number,
  dy: number,
  axis: Press["axis"],
  elapsed: number,
): SwipeDirection | undefined {
  const across = elapsed < 160 ? 32 : 64;
  if (axis !== "y" && Math.abs(dx) > across && Math.abs(dx) > Math.abs(dy) * 1.3)
    return dx < 0 ? "left" : "right";
  if (axis !== "x" && Math.abs(dy) > 80 && Math.abs(dy) > Math.abs(dx) * 1.3)
    return dy < 0 ? "up" : "down";
}

/** Track one pointer. A second finger hands the gesture to pinch zoom or native scrolling. */
export function useSwipe({
  gesture,
  canNavigate,
  mouse,
  slop,
  canStart,
  onDrag,
  onRelease,
  onCancel,
}: Options = {}) {
  const active = useRef<Press | null>(null);
  const dragged = useRef(false);

  function cancel() {
    const press = active.current;
    if (!press) return;
    active.current = null;
    dragged.current = true;
    if (press.axis) gesture?.release();
    onCancel?.();
  }

  return {
    dragged,
    reset() {
      active.current = null;
      dragged.current = false;
    },
    handlers: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        const touch = event.pointerType === "touch";
        if ((!touch && !mouse) || event.button !== 0) return;
        const allowed = canStart?.(event) !== false;
        if (active.current && active.current.id !== event.pointerId) {
          cancel();
          return;
        }
        if (!mouse && !event.isPrimary) return;
        dragged.current = false;
        if (!allowed) {
          active.current = null;
          return;
        }
        const navigates = Boolean(gesture && touch && (canNavigate?.() ?? true));
        active.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          target: event.target,
          at: event.timeStamp,
          lastAt: event.timeStamp,
          dx: 0,
          dy: 0,
          vx: 0,
          vy: 0,
          moved: false,
          navigates,
        };
        if (navigates) gesture?.start?.();
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        const press = active.current;
        if (press?.id !== event.pointerId) return;
        const dx = event.clientX - press.x;
        const dy = event.clientY - press.y;
        const first = !press.moved;
        const elapsed = Math.max(1, event.timeStamp - press.lastAt);
        press.vx = (dx - press.dx) / elapsed;
        press.vy = (dy - press.dy) / elapsed;
        press.dx = dx;
        press.dy = dy;
        press.lastAt = event.timeStamp;
        press.moved ||= Math.hypot(dx, dy) >= (slop ?? (event.pointerType === "touch" ? 10 : 5));
        if (press.moved) {
          dragged.current = true;
          onDrag?.(press, first, event);
        }
        if (!press.navigates || canNavigate?.() === false) return;
        if (!press.axis) {
          if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) press.axis = "x";
          if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) press.axis = "y";
        }
        if (press.axis) gesture?.move(press.axis === "x" ? dx : 0, press.axis === "y" ? dy : 0);
      },
      onPointerUp(event: PointerEvent<HTMLElement>) {
        const press = active.current;
        if (press?.id !== event.pointerId) return false;
        active.current = null;
        const dx = event.clientX - press.x;
        const dy = event.clientY - press.y;
        const elapsed = event.timeStamp - press.at;
        const swipe =
          press.navigates && canNavigate?.() !== false
            ? direction(dx, dy, press.axis, elapsed)
            : undefined;
        if (swipe || press.axis) gesture?.release(swipe);
        if (swipe) dragged.current = true;
        onRelease?.(press, event);
        return !dragged.current && Math.hypot(dx, dy) < 10 && elapsed < 500;
      },
      onPointerCancel(event: PointerEvent<HTMLElement>) {
        if (active.current?.id === event.pointerId) cancel();
      },
      onClickCapture(event: MouseEvent) {
        if (!dragged.current || event.detail === 0) return;
        dragged.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}
