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

/** A setting kept in this browser, readable from React and applied as it changes. */
function storedSetting<T extends string>(key: string, initial: T, apply?: (value: T) => void) {
  const listeners = new Set<() => void>();
  let value = (localStorage.getItem(key) as T | null) ?? initial;
  apply?.(value);
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return {
    set: (next: T) => {
      value = next;
      localStorage.setItem(key, next);
      apply?.(next);
      for (const listener of listeners) listener();
    },
    use: () => useSyncExternalStore(subscribe, () => value),
  };
}

const debug = storedSetting<"off" | "on">("studio-debug", "off");
if (new URLSearchParams(location.search).has("debug")) debug.set("on");

export const setDebug = (on: boolean) => debug.set(on ? "on" : "off");
export const useDebug = () => debug.use() === "on";

export type Appearance = "dark" | "light" | "system";

/** Light, dark or following the system; forces the scheme on the whole document. */
const appearance = storedSetting<Appearance>("studio-appearance", "system", (value) => {
  if (value === "system") delete document.documentElement.dataset.scheme;
  else document.documentElement.dataset.scheme = value;
});

export const setAppearance = appearance.set;
export const useAppearance = appearance.use;
