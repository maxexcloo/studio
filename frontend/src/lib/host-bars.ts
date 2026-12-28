/** What the app draws of the web's bars, and how it hears of them (`lib/host.ts`). */
import type { IconNode } from "lucide";
import { createEffect } from "solid-js";

import type { HostMessages } from "./host";
import { attached } from "./ref";

type Handler = { postMessage: (message: object) => Promise<unknown> };
const handler = (window as unknown as { webkit?: { messageHandlers?: { studio?: Handler } } })
  .webkit?.messageHandlers?.studio;

export const tell = <K extends keyof HostMessages>(
  type: K,
  body: HostMessages[K][0],
): Promise<HostMessages[K][1]> =>
  handler
    ? (handler.postMessage({ type, body }) as Promise<HostMessages[K][1]>)
    : Promise.resolve(undefined as HostMessages[K][1]);

const drawings = new WeakMap<Element, IconNode>();
/** Notes which icon a drawing's first shape came from, so the app can show its symbol. */
export const drew = (shape: Element | undefined, icon: IconNode) =>
  void (shape && drawings.set(shape, icon));
export const iconIn = (el: Element) => {
  const svg = el.matches("svg") ? el : el.querySelector("svg.icon");
  return svg?.firstElementChild ? drawings.get(svg.firstElementChild) : undefined;
};

let listener: (() => void) | undefined;
let queued = false;
/** Something the app draws may have changed, which it hears once the change has settled. */
export const hostChanged = () => {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    listener?.();
  });
};
export const onHostChanged = (run: () => void) => (listener = run);

const observer = new MutationObserver(() => hostChanged());

/**
 * Marks a bar whose controls the app draws in its place: `top` in the navigation bar,
 * `account` for the shell's own.
 */
export const hostBar = (kind: "account" | "top" | undefined) =>
  kind
    ? attached((el: HTMLElement) => {
        el.dataset.hostBar = kind;
        observer.observe(el, {
          attributeFilter: [
            "aria-checked",
            "aria-current",
            "aria-label",
            "aria-pressed",
            "aria-valuenow",
            "disabled",
            "hidden",
            "src",
          ],
          characterData: true,
          childList: true,
          subtree: true,
        });
        hostChanged();
        return hostChanged;
      })
    : undefined;

const covers = new Map<symbol, "sheet" | "viewer">();
/** What covers the page now, the last to open. */
export const cover = () => [...covers.values()].at(-1) ?? "";
/** Has the app's bars step aside while `on` holds, returning as what covers the page starts to close. */
export function useHostCover(on: () => boolean, kind: "sheet" | "viewer") {
  createEffect(on, (shown) => {
    if (!shown) return;
    const key = Symbol();
    covers.set(key, kind);
    hostChanged();
    return () => {
      covers.delete(key);
      hostChanged();
    };
  });
}
