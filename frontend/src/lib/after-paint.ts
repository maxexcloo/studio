/** Runs `work` once the frame under way has painted; returns its cancel. */
export function afterPaint(work: () => void) {
  let timer = 0;
  const frame = requestAnimationFrame(() => (timer = window.setTimeout(work)));
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}
