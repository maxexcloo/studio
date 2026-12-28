/**
 * The bridge to Studio Web (`apple-web/`), the native app around this one. The web says where it is
 * and what its bars hold; the app draws them, and sends presses back to the very controls they stand
 * for, so a screen marks its bar (`hostBar`) and does nothing else. Nothing here runs in a browser.
 */
import type { IconNode } from "lucide";
import { createEffect } from "solid-js";

import { attached } from "./ref";
import { hosted } from "./viewport";

/** A control in one of the web's bars, as the app draws it. */
export type HostItem = {
  id: string;
  label: string;
  /** Its words, where it shows any. */
  text?: string;
  /** The SF Symbol for its icon. */
  symbol?: string;
  /** The menu it opens, which the app asks for as it opens its own. */
  menu?: string;
  role?: "account" | "activity" | "back" | "primary" | "title";
  on?: boolean;
  danger?: boolean;
  disabled?: boolean;
  badge?: string;
  /** A share done, 0 to 1. */
  progress?: number;
  picture?: string;
};
export type HostSearch = { id: string; label: string; text: string };
export type HostSegments = {
  value: string;
  options: { id: string; label: string; symbol?: string }[];
};
export type HostRow = {
  /** What a pick sends back; its place in the list last read. */
  id: number;
  label: string;
  detail?: string;
  hint?: string;
  symbol?: string;
  section?: string;
  divider?: boolean;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  stays?: boolean;
  rows?: HostRow[];
  /** Its rows are read as it opens. */
  lazy?: boolean;
  split?: boolean;
};
export type HostRect = { x: number; y: number; width: number; height: number };
export type HostTheme = { accent: string; background: string; dark: boolean; mode: string };
export type HostState = {
  /** The tab, and what lies over it, deepest last. */
  place: string;
  places: string[];
  stack: string[];
  title: string;
  /** The menu its title opens, such as Settings' sections. */
  titleMenu?: string;
  items: HostItem[];
  /** What a bar at the foot of the screen holds, such as a selection's actions. */
  foot: HostItem[];
  search?: HostSearch;
  segments?: HostSegments;
  badges: Record<string, number>;
  /** What covers the page, so the app's bars step aside. */
  cover: "" | "sheet" | "viewer";
  /** Whether the tab bar shows. */
  tabs: boolean;
};
/** What the web sends, by name, and what the app answers. */
export type HostMessages = {
  state: [HostState, void];
  theme: [HostTheme, void];
  signedOut: [Record<string, never>, void];
  ready: [Record<string, never>, void];
  painted: [Record<string, never>, void];
  haptic: [{ kind: "impact" | "selection" | "success" }, void];
  menu: [{ id: string; rect: HostRect; rows: HostRow[]; hold?: boolean }, void];
  ask: [{ title: string; message: string; action: string; danger: boolean }, boolean];
  notice: [{ id: string; message: string; kind: string; action?: string; seconds?: number }, void];
};

type Handler = { postMessage: (message: object) => Promise<unknown> };
const handler = hosted
  ? (window as unknown as { webkit?: { messageHandlers?: { studio?: Handler } } }).webkit
      ?.messageHandlers?.studio
  : undefined;

export const tell = <K extends keyof HostMessages>(
  type: K,
  body: HostMessages[K][0],
): Promise<HostMessages[K][1]> =>
  handler
    ? (handler.postMessage({ type, body }) as Promise<HostMessages[K][1]>)
    : Promise.resolve(undefined as HostMessages[K][1]);

export const haptic = (kind: HostMessages["haptic"][0]["kind"]) =>
  void (hosted && tell("haptic", { kind }));

const drawings = new WeakMap<Element, IconNode>();
/** Notes which icon a drawing's first shape came from, so the app can show its symbol. */
export const drew = (shape: Element | undefined, icon: IconNode) =>
  void (hosted && shape && drawings.set(shape, icon));
export const iconIn = (el: Element) => {
  const svg = el.matches("svg") ? el : el.querySelector("svg.icon");
  return svg?.firstElementChild ? drawings.get(svg.firstElementChild) : undefined;
};

let listener: (() => void) | undefined;
let queued = false;
/** Something the app draws may have changed, which it hears once the change has settled. */
export const hostChanged = () => {
  if (!hosted || queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    listener?.();
  });
};
export const onHostChanged = (run: () => void) => (listener = run);

const observer = hosted ? new MutationObserver(() => hostChanged()) : undefined;

/**
 * Marks a bar whose controls the app draws in its place: `top` in the navigation bar, `foot` at the
 * foot of the screen, `pages` as the title's segments, `account` for the shell's own.
 */
export const hostBar = (kind: "account" | "foot" | "pages" | "top" | undefined) =>
  hosted && kind
    ? attached((el: HTMLElement) => {
        el.dataset.hostBar = kind;
        observer!.observe(el, {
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
export function useHostCover(on: () => boolean, kind: "sheet" | "viewer" = "sheet") {
  if (!hosted) return;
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
