// One tiny React hook per gesture. Handlers are effect events, so callers may pass inline functions.
import { type RefObject, useEffect, useEffectEvent } from "react";

import { bindKey } from "./keys";
import { attachDragSensor, type DragHandlers, type SensorMode } from "./sensor";
import { attachSnapDismiss } from "./snapDismiss";
import { attachZoom } from "./zoom";

export function useKey(key: string, handler: (event: KeyboardEvent) => void, enabled = true) {
  const onKey = useEffectEvent(handler);
  useEffect(() => (enabled ? bindKey(key, (event) => onKey(event)) : undefined), [key, enabled]);
}

export function useDragSensor(
  ref: RefObject<HTMLElement | null>,
  handlers: DragHandlers,
  mode: SensorMode = "auto",
) {
  const onStart = useEffectEvent(() => handlers.onStart?.());
  const onMove = useEffectEvent((dx: number, dy: number) => handlers.onMove(dx, dy));
  const onEnd = useEffectEvent(() => handlers.onEnd?.());
  useEffect(() => {
    if (!ref.current) return;
    return attachDragSensor(ref.current, { onEnd, onMove, onStart }, mode);
  }, [ref, mode]);
}

export function useSnapDismiss(
  scroller: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
  onDismiss: () => void,
  /** Re-attaches when the overlay mounts its elements. */
  active = true,
) {
  const dismiss = useEffectEvent(onDismiss);
  useEffect(() => {
    if (!active || !scroller.current || !content.current) return;
    return attachSnapDismiss({
      content: content.current,
      onDismiss: () => dismiss(),
      scroller: scroller.current,
    });
  }, [scroller, content, active]);
}

export function useZoom(container: RefObject<HTMLElement | null>, src: string) {
  useEffect(
    () => (container.current ? attachZoom(container.current, src) : undefined),
    [container, src],
  );
}
