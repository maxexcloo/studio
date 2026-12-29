// When and how much to read ahead: once the reader is still, and as the connection can spare.
import { createSignal } from "solid-js";

import type { Page } from "./pages";

/**
 * The pages whose code the idle warm-up has read ahead, on a connection that can spare it, which the
 * composer's dock builds behind. None mounts before its first visit: a hidden page still pays for
 * every event and measure of a shown one.
 */
export const [ahead, setAhead] = createSignal<Page[]>([]);

/** Runs `work` once the browser is idle, or after half a second where it can't say; returns its cancel. */
export function whenIdle(work: () => void) {
  if (!("requestIdleCallback" in window)) {
    const timer = setTimeout(work, 500);
    return () => clearTimeout(timer);
  }
  const idle = requestIdleCallback(work, { timeout: 2000 });
  return () => cancelIdleCallback(idle);
}

// When the reader last scrolled, tapped or typed, so what is read ahead waits until they're still.
let lastInput = 0;
for (const type of ["keydown", "pointerdown", "scroll", "wheel"])
  addEventListener(type, () => (lastInput = performance.now()), { capture: true, passive: true });

/**
 * Runs `work` in an idle moment once the reader has been still for a second, so it lands in no
 * scroll, nor the motion a tap starts; returns its cancel.
 */
export function whenStill(work: () => void) {
  let cancel = () => {};
  const wait = () =>
    (cancel = whenIdle(() => (performance.now() - lastInput < 1000 ? wait() : work())));
  wait();
  return () => cancel();
}

/**
 * Whether the connection has proved slow: the data-saving setting or a 2G or 3G link where the
 * browser says, else measured from Studio's own recent requests, since iPhones say nothing. Slow is
 * a first byte waited for over half a second, or larger downloads arriving under about 2 Mbps.
 */
export function slowLink() {
  const connection = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } })
    .connection;
  if (connection?.saveData || /2g|3g/.test(connection?.effectiveType ?? "")) return true;
  const own = (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
    .filter((e) => e.name.startsWith(location.origin) && e.transferSize > 0 && e.responseStart > 0)
    .slice(-30);
  const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  if (own.length >= 3 && median(own.map((e) => e.responseStart - e.requestStart)) > 500)
    return true;
  const big = own.filter((e) => e.encodedBodySize > 20_000 && e.responseEnd > e.responseStart);
  // Bits a millisecond are kilobits a second.
  const kbps = big.map((e) => (e.encodedBodySize * 8) / (e.responseEnd - e.responseStart));
  return big.length >= 2 && median(kbps) < 2000;
}
