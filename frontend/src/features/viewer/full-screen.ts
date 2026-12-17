import { createEffect, onCleanup, untrack } from "solid-js";

import { desktop } from "../../lib/viewport";

const leave = () => document.fullscreenElement && void document.exitFullscreen().catch(() => {});

/**
 * The viewer's Full Screen is its bars hidden (`ui` false) and, where the browser allows it, the
 * browser full screen too: either way in or out takes both, so they never disagree. iPhones have no
 * element full screen, so there it only hides the bars. A phone waits out a double tap's window
 * first, so a double tap that zooms never flashes full screen; the tap's activation outlasts it.
 */
export function useFullScreen(
  ui: () => boolean,
  setUi: (on: boolean) => void,
  live: () => boolean,
) {
  const left = () => !document.fullscreenElement && !untrack(ui) && setUi(true);
  document.addEventListener("fullscreenchange", left);
  onCleanup(() => {
    document.removeEventListener("fullscreenchange", left);
    leave();
  });
  createEffect(
    () => live() && ui(),
    (shown) => {
      if (shown || !untrack(live)) return void leave();
      const root = document.documentElement;
      if (!root.requestFullscreen || document.fullscreenElement) return;
      const t = setTimeout(
        () => void root.requestFullscreen({ navigationUI: "hide" }).catch(() => {}),
        desktop() ? 0 : 300,
      );
      return () => clearTimeout(t);
    },
  );
}
