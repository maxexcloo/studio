/** Touch handlers: spreading two fingers asks for a larger step (1), pinching a smaller one (-1); one step per gesture. */
export function pinch(step: (by: -1 | 1) => void) {
  let start = 0;
  const gap = (e: TouchEvent) =>
    Math.hypot(
      e.touches[0].clientX - e.touches[1].clientX,
      e.touches[0].clientY - e.touches[1].clientY,
    );
  return {
    onTouchStart: (e: TouchEvent) => {
      start = e.touches.length === 2 ? gap(e) : 0;
    },
    onTouchMove: (e: TouchEvent) => {
      if (!start || e.touches.length !== 2) return;
      const ratio = gap(e) / start;
      if (ratio > 1.3 || ratio < 0.77) {
        step(ratio > 1 ? 1 : -1);
        start = 0;
      }
    },
  };
}
