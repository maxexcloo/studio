import { useSyncExternalStore } from "react";

type Navigator = globalThis.Navigator & { standalone?: boolean };

export const framed = window.self !== window.top;
export const standalone =
  matchMedia("(display-mode: standalone)").matches || (navigator as Navigator).standalone === true;
export const noHistory = framed || standalone;

document.documentElement.dataset.standalone = String(standalone);
document.documentElement.dataset.framed = String(framed);

/** Keeps fixed bars above the iOS software keyboard, which overlays rather than resizes. */
const viewport = window.visualViewport;
if (viewport) {
  const update = () => {
    const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
    document.documentElement.style.setProperty("--keyboard-inset", `${Math.round(inset)}px`);
    document.documentElement.toggleAttribute("data-keyboard", inset > 0);
  };
  viewport.addEventListener("resize", update);
  viewport.addEventListener("scroll", update);
  update();
}

function subscribeOnline(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

export function useOnline() {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine);
}

const debugListeners = new Set<() => void>();
let debug =
  new URLSearchParams(location.search).has("debug") || localStorage.getItem("studio-debug") === "1";

export function setDebug(on: boolean) {
  debug = on;
  localStorage.setItem("studio-debug", on ? "1" : "0");
  for (const listener of debugListeners) listener();
}

export function useDebug() {
  return useSyncExternalStore(
    (listener) => {
      debugListeners.add(listener);
      return () => debugListeners.delete(listener);
    },
    () => debug,
  );
}
