/**
 * Where a page was left, for its reload alone, whether asked for, an update's or a browser's that had
 * dropped the page. Each view gives its place as the page hides, as a phone can end one it has
 * hidden without another word; a visit by a link or a new tab starts afresh.
 */
const KEY = "studio-left";
const [visit] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
const left: Record<string, unknown> =
  visit?.type === "navigate" ? {} : JSON.parse(sessionStorage.getItem(KEY) ?? "{}");
const places = new Map<string, () => unknown>();

const save = () =>
  sessionStorage.setItem(
    KEY,
    JSON.stringify(Object.fromEntries([...places].map(([key, place]) => [key, place()]))),
  );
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
