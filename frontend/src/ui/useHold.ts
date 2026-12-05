import { useEffect, useRef } from "react";

const holdTime = 500;
const holdSlop = 10;

/**
 * A button whose click acts and whose hold, right-click, Menu key or Shift+F10 opens a menu at
 * the press point, or just below the button for the keyboard. Spread the handlers on the button
 * and skip the click where `consumeClick` answers true. Movement or a change of `key` cancels a press.
 */
export function useHold(key: string, open: (at: { x: number; y: number }) => void) {
  const press = useRef<{ x: number; y: number; timer: number }>(undefined);
  const suppressClick = useRef(false);
  const heldTouch = useRef(false);
  function stop() {
    window.clearTimeout(press.current?.timer);
    press.current = undefined;
  }
  function cancel() {
    if (press.current) suppressClick.current = true;
    stop();
  }
  useEffect(() => stop, [key]);
  return {
    onPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
      stop();
      if (!event.isPrimary) {
        suppressClick.current = true;
        return;
      }
      if (event.button !== 0) return;
      suppressClick.current = false;
      heldTouch.current = false;
      const button = event.currentTarget;
      const { clientX: x, clientY: y, pointerType } = event;
      button.setPointerCapture(event.pointerId);
      press.current = {
        x,
        y,
        timer: window.setTimeout(() => {
          suppressClick.current = true;
          heldTouch.current = pointerType === "touch";
          button.focus({ preventScroll: true });
          open({ x, y });
        }, holdTime),
      };
    },
    onPointerMove(event: React.PointerEvent<HTMLButtonElement>) {
      const start = press.current;
      if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) <= holdSlop)
        return;
      cancel();
    },
    onPointerUp: stop,
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
    onTouchEnd(event: React.TouchEvent<HTMLButtonElement>) {
      if (!heldTouch.current) return;
      heldTouch.current = false;
      // A synthetic mouse press on release would dismiss the menu as an outside press.
      event.preventDefault();
    },
    onContextMenu(event: React.MouseEvent<HTMLButtonElement>) {
      event.preventDefault();
      if (event.button !== 2) return;
      event.currentTarget.focus({ preventScroll: true });
      open({ x: event.clientX, y: event.clientY });
    },
    onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      open({ x: rect.left + rect.width / 2, y: rect.bottom });
    },
    consumeClick(event: React.MouseEvent<HTMLButtonElement>) {
      if (!event.detail || !suppressClick.current) return false;
      suppressClick.current = false;
      return true;
    },
  };
}
