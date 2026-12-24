import { flush } from "solid-js";

const steps = new Set<() => void>();
let frame = 0;

function run() {
  // Every caller shares one slice of each frame, oldest first, so many at once still keep it short.
  const end = performance.now() + 6;
  for (const step of steps) {
    if (performance.now() > end) break;
    step();
    flush();
  }
  frame = steps.size ? requestAnimationFrame(run) : 0;
}

/** Runs `step` once a frame, within a budget shared with every other caller, until the returned stop. */
export function eachFrame(step: () => void) {
  steps.add(step);
  frame ||= requestAnimationFrame(run);
  return () => void steps.delete(step);
}
