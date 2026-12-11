import { onEvent } from "../../queries/events";

const title = document.title;

/** Counts your own work that finishes while Studio is hidden, as "(2) Studio" in the title and the installed app's badge, until you return. */
export function trackFinishedAway() {
  let count = 0;
  onEvent("job.done", (job) => {
    if (!document.hidden || job.origin === "dream") return;
    document.title = `(${++count}) ${title}`;
    void navigator.setAppBadge?.(count).catch(() => {});
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !count) return;
    count = 0;
    document.title = title;
    void navigator.clearAppBadge?.().catch(() => {});
  });
}
