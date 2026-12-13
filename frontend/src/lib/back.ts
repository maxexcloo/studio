import { createEffect } from "solid-js";

import { installedIos } from "./viewport";

/**
 * Back closes the top sheet or dialog. Each one open takes a history entry at the same address,
 * which Back pops; closing it any other way takes the entry back off, so history never grows.
 * The router never sees these entries: their pops stop here, and a route change made from one
 * replaces it rather than stacking above it. Route-backed overlays already close on Back and take
 * none, and the installed iOS app, which keeps a single entry, takes none either.
 */
/** Each open layer's close, by id. */
const open = new Map<number, () => void>();
/** Ids of the layers whose entries sit on top of history, oldest first. */
const entries: number[] = [];
let ids = 0,
  // Pops of our own entries still to arrive, and the route change waiting for them.
  popping = 0,
  leaving = 0,
  deferred: (() => void)[] = [];
const resume = () => deferred.splice(0).forEach((run) => run());

addEventListener(
  "popstate",
  (e) => {
    if (popping) {
      e.stopImmediatePropagation();
      if (!--popping) resume();
      return;
    }
    const at = entries.at(-1);
    if (at === undefined) return;
    e.stopImmediatePropagation();
    entries.pop();
    open.get(at)?.();
  },
  true,
);

// Entries closed in one go leave together, in one traversal.
const settle = () => {
  let n = 0;
  while (entries.length && !open.has(entries.at(-1)!)) {
    entries.pop();
    n++;
  }
  if (!n) return;
  popping++;
  history.go(-n);
};

/** Adds an entry for a layer while `on` holds; Back then calls `close`. */
export function useBack(on: () => boolean, close: () => void) {
  createEffect(on, (shown) => {
    if (!shown || installedIos) return;
    const id = ++ids;
    open.set(id, close);
    entries.push(id);
    history.pushState({ ...history.state, layer: id }, "");
    return () => {
      open.delete(id);
      if (leaving++) return;
      queueMicrotask(() => {
        leaving = 0;
        settle();
        if (!popping) resume();
      });
    };
  });
}

/**
 * Wraps the router's history writes: a route change waits for our pending pops, and one made from
 * a layer's entry replaces that entry, leaving the layer without one.
 */
export function routeChange(write: (replace: boolean) => void, replace: boolean) {
  const run = () => {
    const on = entries.length > 0 && history.state?.layer === entries.at(-1);
    if (on) entries.pop();
    write(replace || on);
  };
  if (popping || leaving) deferred.push(run);
  else run();
}
