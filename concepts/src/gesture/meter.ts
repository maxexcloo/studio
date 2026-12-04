/** Counters the debug overlay turns into rates; incrementing is free when nobody reads them. */
export const meter = {
  input: 0,
  present: 0,
  longTasks: 0,
  longestTask: 0,
};

if (PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      meter.longTasks += 1;
      meter.longestTask = Math.max(meter.longestTask, entry.duration);
    }
  }).observe({ type: "longtask", buffered: true });
}
