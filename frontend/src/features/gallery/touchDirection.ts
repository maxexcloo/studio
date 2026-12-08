const touchSlop = 8;

export type TouchStart = { x: number; y: number };

/** Which way a touch on the date scrubber has moved past the slop, if it has. */
export function touchDirection(start: TouchStart, event: { clientX: number; clientY: number }) {
  const x = Math.abs(event.clientX - start.x);
  const y = Math.abs(event.clientY - start.y);
  if (Math.max(x, y) < touchSlop) return;
  return x >= y ? "horizontal" : "vertical";
}
