/**
 * Reads a pinch as steps of size at a point: two fingers moved apart or together step once, and
 * Ctrl (a trackpad pinch) or Cmd with the wheel steps at most four times a second. A grid's zoom
 * follows it on every screen that has one.
 */
export function pinch(step: (bigger: boolean, x: number, y: number) => void) {
  const fingers = new Map<number, { x: number; y: number }>();
  let span = 0,
    stepped = false,
    wheeled = 0;
  const gap = () => {
    const [a, b] = [...fingers.values()];
    return Math.hypot(a!.x - b!.x, a!.y - b!.y);
  };
  return {
    /** Notes a finger; true as the second lands and a pinch starts. */
    down(e: PointerEvent) {
      if (e.pointerType === "mouse") return false;
      // A swipe between pages takes its finger's lift with it, so the first finger down starts afresh.
      if (e.isPrimary) fingers.clear();
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (fingers.size !== 2) return false;
      span = gap();
      stepped = false;
      return true;
    },
    move(e: PointerEvent) {
      if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (fingers.size !== 2 || stepped) return;
      const ratio = gap() / span;
      if (ratio <= 1.3 && ratio >= 0.77) return;
      const [a, b] = [...fingers.values()];
      step(ratio > 1, (a!.x + b!.x) / 2, (a!.y + b!.y) / 2);
      stepped = true;
    },
    lift: (e: PointerEvent) => void fingers.delete(e.pointerId),
    wheel(e: WheelEvent) {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (Date.now() - wheeled < 250) return;
      wheeled = Date.now();
      step(e.deltaY < 0, e.clientX, e.clientY);
    },
  };
}
