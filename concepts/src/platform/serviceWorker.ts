import { reloadOnNextNavigation } from "./router";

/** Registers the shell cache; a new build takes over silently on the next navigation. */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController) reloadOnNextNavigation();
  });
  void navigator.serviceWorker.register("/sw.js");
}
