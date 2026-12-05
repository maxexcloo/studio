import { useCallback, useEffect, useMemo, useRef } from "react";

import { usePhone } from "../../ui/usePhone";

// A still press this long (ms) is a hold; moving further than this (px) is a scroll instead.
const holdDelay = 400;
const holdSlop = 10;

/**
 * A phone's hold over any tile with `data-media-id` (or `data-hold-id`): `onHold` hears the tile's
 * ID and opens its menu or selects it. `held` marks the tile whose release must not also open it.
 * A second finger, movement or a scroll cancels the hold. The release is watched on the window, so
 * it still ends the hold after virtualisation has removed the tile it began on; it then cancels the
 * click and mouse events, so a menu the hold opened doesn't take them as outside presses. The
 * result stays the same object, so memoised tiles skip scroll renders.
 */
export function useHoldToSelect(onHold: (id: string) => void) {
  const phone = usePhone();
  const held = useRef<string | null>(null);
  const latest = useRef({ phone, onHold });
  latest.current = { phone, onHold };
  const press = useRef<(() => void) | null>(null);
  useEffect(() => () => press.current?.(), []);
  const onTouchStart = useCallback((event: React.TouchEvent) => {
    press.current?.();
    held.current = null;
    const element = (event.target as Element).closest<HTMLElement>("[data-media-id]");
    if (event.touches.length !== 1 || !element || !latest.current.phone) return;
    const { clientX: x, clientY: y } = event.touches[0];
    let fired = false;
    const move = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch || Math.hypot(touch.clientX - x, touch.clientY - y) > holdSlop) stop();
    };
    const release = (event: TouchEvent) => {
      if (fired && event.cancelable) event.preventDefault();
      stop();
    };
    const listeners = [
      ["touchmove", move, { capture: true, passive: true }],
      ["touchend", release, { capture: true, passive: false }],
      ["touchcancel", () => stop(), { capture: true, passive: true }],
      ["scroll", () => stop(), { capture: true, passive: true }],
    ] as const;
    const hold = () => {
      held.current = element.dataset.holdId ?? element.dataset.mediaId!;
      latest.current.onHold(held.current);
    };
    const timer = window.setTimeout(() => {
      fired = true;
      // Until the finger lifts, the system's text selection takes nothing (MediaTile.module.css).
      document.documentElement.dataset.holding = "";
      hold();
    }, holdDelay);
    function stop() {
      window.clearTimeout(timer);
      delete document.documentElement.dataset.holding;
      for (const [type, listener, options] of listeners)
        window.removeEventListener(type, listener as EventListener, options);
      press.current = null;
    }
    for (const [type, listener, options] of listeners)
      window.addEventListener(type, listener as EventListener, options);
    press.current = stop;
  }, []);
  return useMemo(
    () => ({
      handlers: { onTouchStart },
      held,
      /** True, once, for the click that ends a hold on `id`. */
      consumeHold(id: string) {
        if (held.current !== id) return false;
        held.current = null;
        return true;
      },
    }),
    [onTouchStart],
  );
}
