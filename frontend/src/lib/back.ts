import type { LocationChange } from "@solidjs/router";
import { createEffect, createSignal } from "solid-js";

import { desktop, ios } from "./viewport";

/**
 * History's one rule: an entry Studio opened closes by going back to where it was opened from; one
 * opened directly, by a link, swaps for its home address. Each push is marked `pushed` and a
 * replace keeps the mark of the entry it replaces. iOS, in Safari or installed, replaces on every
 * route change, leaving the edge swipe no history to step through Studio with, and marks none.
 *
 * Back closes the top sheet or dialog. Each one open takes a history entry at the same address,
 * which Back pops; closing it any other way takes the entry back off, so history never grows.
 * The router never sees these entries: their pops stop here and return to the address it shows.
 * A route push made from one takes it over rather than stacking above it; a replace keeps it.
 * Route-backed overlays already close on Back and take none, and nothing does on iOS.
 *
 * On desktop, menus, dialogs and modes (`useDismiss`) take no entry, so opening one leaves Forward
 * alone; Back closes them as it moves the page beneath. A step forward onto the entry of a layer
 * since closed steps straight back, so it never leaves a Back that does nothing.
 */
/** Each open layer's close, by id. */
const open = new Map<number, () => void>();
/** Closes of open layers that took no entry. */
const loose = new Set<() => void>();
/** The address of each open layer that has its own, such as Browse's, by id. */
const addresses = new Map<number, string>();
/** Ids of the layers whose entries sit on top of history, oldest first. */
const entries: number[] = [];
let ids = 0,
  // Pops of our own entries still to arrive, and the history steps waiting for them.
  popping = 0,
  leaving = 0,
  // Whether a leave's step back is on its way: one press can reach two closers, and a second step
  // would leave the page beneath too.
  stepping = false,
  deferred: (() => void)[] = [];
/** Whether a leave's step back is on its way, so what it closes can start closing at the press. */
const [departing, setDeparting] = createSignal(false);
export { departing };
const resume = () => {
  while (deferred.length && !popping && !leaving) deferred.shift()!();
};
const afterPops = (run: () => void) => (popping || leaving ? deferred.push(run) : run());

const address = () => location.pathname + location.search + location.hash;
/** The address the router shows, which a layer's entry may have moved on from. */
let here = address(),
  // Whether a replace under open layers left the address beneath them behind.
  behind = false;
/** The address history should show: the topmost open layer's own, else the router's. */
const shown = () => {
  for (const id of entries.toReversed()) {
    const at = addresses.get(id);
    if (at) return at;
  }
  return here;
};
const sync = () => {
  if (address() !== shown()) history.replaceState(history.state, "", shown());
  if (!entries.length) behind = false;
};
// A layer's entry outlives its layer across a reload or a step forward: cleared, its address swaps
// home on close rather than stepping back onto itself.
const clearStray = () => {
  const layer = history.state?.layer;
  if (layer !== undefined && !entries.includes(layer))
    history.replaceState({ ...history.state, layer: undefined, pushed: false }, "");
};
clearStray();

addEventListener(
  "popstate",
  (e) => {
    stepping = false;
    // A task later: the router reads this pop in its own listener, and a flush between the two would
    // show what is leaving at its old address again, mounting it a second time.
    setTimeout(() => setDeparting(false));
    if (popping) {
      e.stopImmediatePropagation();
      if (--popping) return;
      sync();
      resume();
      return;
    }
    for (const close of loose) close();
    const at = entries.at(-1);
    if (at === undefined) {
      if (desktop() && history.state?.layer !== undefined) {
        e.stopImmediatePropagation();
        skipEntry();
        return;
      }
      clearStray();
      here = address();
      return;
    }
    e.stopImmediatePropagation();
    entries.pop();
    sync();
    open.get(at)?.();
  },
  true,
);

// Entries closed in one go leave together, in one traversal; those closed while it is under way
// wait for it, as WebKit merges overlapping ones.
const settle = () => {
  if (popping) return void deferred.unshift(settle);
  let n = 0;
  while (entries.length && !open.has(entries.at(-1)!)) {
    entries.pop();
    n++;
  }
  if (!n) return;
  popping++;
  history.go(-n);
};

/**
 * Adds an entry for a layer while `on` holds; Back then calls `close`. A layer with its own address
 * (`at`, such as "?civitai") shows it while on top, so a reload or a shared link opens it again.
 */
export function useBack(on: () => boolean, close: () => void, at?: () => string | undefined) {
  let layer: number | undefined;
  createEffect(on, (shown) => {
    if (!shown || ios) return;
    const id = (layer = ++ids);
    open.set(id, close);
    const push = () => {
      if (!open.has(id)) return;
      entries.push(id);
      const own = at?.();
      history.pushState({ ...history.state, layer: id }, "", own);
      if (own) addresses.set(id, address());
    };
    // A step back still under way, as from the menu that opened this, would take the entry with it.
    if (popping) deferred.push(push);
    else push();
    return () => {
      layer = undefined;
      addresses.delete(id);
      open.delete(id);
      if (leaving++) return;
      queueMicrotask(() => {
        leaving = 0;
        settle();
        if (!popping) resume();
      });
    };
  });
  // A layer that changes its address while open, such as Browse moving to another source.
  createEffect(
    () => at?.(),
    (to) => {
      if (!to || layer === undefined) return;
      const { pathname, search, hash } = new URL(to, location.href);
      addresses.set(layer, pathname + search + hash);
      // On an entry that is leaving, such as the menu's that picked it, it shows once that one goes.
      if (history.state?.layer === entries.at(-1)) sync();
    },
  );
}

/** As `useBack`, for menus, dialogs and modes: on desktop they take no entry. */
export function useDismiss(on: () => boolean, close: () => void) {
  createEffect(
    () => on() && desktop(),
    (shown) => {
      if (!shown) return;
      loose.add(close);
      return () => loose.delete(close);
    },
  );
  useBack(() => on() && !desktop(), close);
}

/** Steps back off the entry just stepped onto, unseen by the router: one whose view has gone. */
export function skipEntry() {
  popping++;
  history.go(-1);
}

/**
 * Wraps the router's history writes; a write waits for our pending pops. A push from a layer's
 * entry takes it over, unless the address beneath is behind: then it first steps off the layers,
 * bringing that address up to date.
 */
export function routeChange(to: LocationChange, write: (to: LocationChange) => void) {
  afterPops(function run() {
    const layer = entries.length > 0 && history.state?.layer === entries.at(-1);
    const replace = !!to.replace || ios;
    if (layer && !replace) entries.pop();
    if (layer && !replace && behind) {
      popping++;
      history.go(-1);
      deferred.push(run);
      return;
    }
    if (layer && replace) behind = true;
    write({
      ...to,
      replace: replace || layer,
      state: {
        ...(to.state as object),
        pushed: !ios && (!to.replace || !!history.state?.pushed),
        ...(layer && replace && { layer: history.state.layer }),
      },
    });
    here = address();
  });
}

/** Adds an entry at this address carrying `state`, as a route push would; Back leaves it. */
export const pushEntry = (state: object) =>
  routeChange({ value: address(), state }, (to) =>
    history[to.replace ? "replaceState" : "pushState"](to.state, "", to.value),
  );

/**
 * Leaves the current entry, and any layers over it, when it carries `mark`: back to where Studio
 * opened it from. Otherwise `home` swaps it for its home address, as it always does on iOS, where
 * the entry took the place of the one it was opened from.
 */
export function leave(home: () => void, mark = "pushed") {
  afterPops(() => {
    if (stepping) return;
    if (ios || !history.state?.[mark]) return home();
    // An address takes the layers over it along; layers left open over anything else keep it.
    if (mark !== "pushed" && entries.length) return;
    const n = entries.length + 1;
    entries.length = 0;
    behind = false;
    stepping = true;
    setDeparting(true);
    history.go(-n);
  });
}
