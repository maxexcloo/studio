import { preload } from "./preload";

/** When the browser is idle, reads the other pages' code and first data, so a first visit shows at once; returns its cancel. */
export function warmPages(dream: boolean) {
  const warm = () => {
    preload("videos");
    if (dream) preload("dream");
  };
  if (!("requestIdleCallback" in window)) {
    const timer = setTimeout(warm, 500);
    return () => clearTimeout(timer);
  }
  const idle = requestIdleCallback(warm, { timeout: 2000 });
  return () => cancelIdleCallback(idle);
}
