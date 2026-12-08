// Measures this device for administrators: frame gaps while scrolling, long tasks where the browser
// reports them, and each tap's wait for the next frame. Every 10 s of scrolling, and as the page
// hides, a summary goes to Studio, which keeps the latest in memory.
import { api } from "studio-web";

// A gap of more than two 60 Hz frames counts as dropped.
const droppedGap = 34;
const reportAfterMs = 10_000;
// Scrolling has stopped once no scroll event arrives for this long.
const settleMs = 250;

const percentile = (values: number[], fraction: number) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))]
    : 0;
};
const round = (value: number) => Math.round(value * 10) / 10;

export function startPerformanceProbe() {
  let gaps: number[] = [];
  let taps: number[] = [];
  let longTasks: number[] = [];
  let last = 0;
  let lastScroll = 0;
  let frame = 0;

  const report = () => {
    if (!gaps.length && !taps.length) return;
    const scrollMs = gaps.reduce((sum, gap) => sum + gap, 0);
    void api
      .request("POST /api/diagnostics/performance", {
        body: {
          path: `/${location.pathname.split("/")[1] ?? ""}`,
          screen: `${innerWidth}x${innerHeight}@${devicePixelRatio}`,
          standalone: matchMedia("(display-mode: standalone)").matches,
          scrollMs: Math.round(scrollMs),
          frames: gaps.length,
          frameP50: round(percentile(gaps, 0.5)),
          frameP95: round(percentile(gaps, 0.95)),
          frameMax: round(Math.max(0, ...gaps)),
          dropped: gaps.filter((gap) => gap > droppedGap).length,
          longTasks: longTasks.length,
          longTaskMs: Math.round(longTasks.reduce((sum, task) => sum + task, 0)),
          taps: taps.length,
          tapP50: round(percentile(taps, 0.5)),
          tapMax: round(Math.max(0, ...taps)),
        },
      })
      .catch(() => {});
    gaps = [];
    taps = [];
    longTasks = [];
  };

  const sample = (time: number) => {
    if (last) gaps.push(time - last);
    last = time;
    if (performance.now() - lastScroll < settleMs) {
      frame = requestAnimationFrame(sample);
      return;
    }
    frame = last = 0;
    if (gaps.reduce((sum, gap) => sum + gap, 0) >= reportAfterMs) report();
  };
  const onScroll = () => {
    lastScroll = performance.now();
    frame ||= requestAnimationFrame(sample);
  };
  // After the app's own handlers: the time from the tap to the start of the frame that shows it.
  const onClick = (event: MouseEvent) =>
    requestAnimationFrame(() => taps.push(performance.now() - event.timeStamp));
  const onHide = () => document.visibilityState === "hidden" && report();

  let observer: PerformanceObserver | undefined;
  if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTasks.push(entry.duration);
    });
    observer.observe({ type: "longtask" });
  }
  // Capture sees every scroller, including scrolling dialogs and panes.
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  window.addEventListener("click", onClick, { passive: true });
  document.addEventListener("visibilitychange", onHide);
  return () => {
    report();
    observer?.disconnect();
    cancelAnimationFrame(frame);
    document.removeEventListener("scroll", onScroll, { capture: true });
    window.removeEventListener("click", onClick);
    document.removeEventListener("visibilitychange", onHide);
  };
}
