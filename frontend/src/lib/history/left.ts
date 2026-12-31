/**
 * Where a page was left, for its reload alone, whether asked for, an update's or a browser's that had
 * dropped the page. Each view gives its place as the page hides, as a phone can end one it has
 * hidden without another word; a visit by a link or a new tab starts afresh.
 */
const KEY = "studio-left";
const [visit] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
/** What was kept, or nothing where storage refuses or holds something else. */
const read = (): Record<string, unknown> => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
};
const left = visit?.type === "navigate" ? {} : read();
const places = new Map<string, () => unknown>();

const save = () => {
  const kept = Object.fromEntries([...places].map(([key, place]) => [key, place()]));
  try {
    sessionStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // Storage may be refused or full: a reload then starts afresh.
  }
};
addEventListener("pagehide", save);
document.addEventListener("visibilitychange", () => document.hidden && save());

/** Reads `place` as the page hides, for `leftAt` to find after a reload; returns the undo. */
export function onLeave(key: string, place: () => unknown) {
  places.set(key, place);
  return () => void (places.get(key) === place && places.delete(key));
}

/** What the page before the reload held under `key`, once. */
export function leftAt<T>(key: string) {
  const was = left[key] as T | undefined;
  delete left[key];
  return was;
}
