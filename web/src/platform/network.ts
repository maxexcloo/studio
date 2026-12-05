import { useSyncExternalStore } from "react";

import type { Lifecycle } from "../events/stream.ts";

/** The page's network and visibility, which decide whether the event stream stays open. */
export const pageLifecycle: Lifecycle = {
  online: () => navigator.onLine,
  subscribe(change) {
    window.addEventListener("online", change);
    window.addEventListener("offline", change);
    document.addEventListener("visibilitychange", change);
    return () => {
      window.removeEventListener("online", change);
      window.removeEventListener("offline", change);
      document.removeEventListener("visibilitychange", change);
    };
  },
  visible: () => document.visibilityState === "visible",
};

export function useOnline() {
  return useSyncExternalStore(pageLifecycle.subscribe, pageLifecycle.online, () => true);
}
