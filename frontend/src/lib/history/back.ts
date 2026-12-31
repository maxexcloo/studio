import type { LocationChange } from "@solidjs/router";
import { createEffect, createSignal, onCleanup } from "solid-js";

import { afterPaint } from "../screen/after-paint";
import { desktop, ios } from "../screen/viewport";

/**
 * History's one rule: an entry Studio opened closes by going back to where it was opened from; one
 * opened directly, by a link, swaps for its home address. Each push is marked `pushed` and a
 * replace keeps the mark of the entry it replaces. iOS, in Safari or installed, replaces on every
 * route change, leaving the edge swipe no history to step through Studio with, and marks none:
 * its one entry carries the `trail` of addresses left behind instead, which closing steps back
 * along. The router scrolls nothing: each page keeps its own place.
 *
 * Back closes the top sheet or dialog. Each one open takes a history entry at the same address,
 * which Back pops; closing it any other way takes the entry back off, so history never grows.
 * The router never sees these entries: their pops stop here and return to the address it shows.
 * A route push made from one first steps off the layers, so the page they were over lies straight
 * beneath the new one; a replace keeps them. Back on that page, a layer that `reopens` opens again
 * and one that stayed open, as a mode does, takes its entry again. Route-backed overlays already close on Back and take none,
 * and nothing does on iOS.
 *
 * On desktop, menus, popups and modes (`useDismiss`) take no entry, so opening one leaves Forward
 * alone; Back closes them as it moves the page beneath. A step onto the entry of a layer since
 * closed, forward or after a reload, steps straight back, so it never leaves a Back that does
 * nothing.
 */
/** Each open layer's close, by id. */
const open = new Map<number, () => void>();
/** Closes of open layers that took no entry, each with the depth in history it opened at. */
const loose = new Map<() => void, number>();
/** The address of each open layer that has its own, such as Browse's, by id. */
const addresses = new Map<number, string>();
/** Ids of the layers whose entries sit on top of history, oldest first. */
const entries: number[] = [];
/** How many entries above its page each open layer's lies, which its entry carries too. */
const levels = new Map<number, number>();
/** How each layer that opens again does so, by a key, and those showing. */
const reopens = new Map<string, () => void>();
const showing = new Set<string>();
/** Those showing as the router set out, which writes its entry only once the page it opens is ready. */
let setOut: string[] = [];
/** Called as the router sets out for another page. */
export const departs = () => (setOut = [...showing]);
const toReopen = () => [...new Set([...setOut, ...showing])];
/** Ids of the layers a push stepped off that stayed open, as a mode does: back on the entry that names them (`floats`), each takes an entry again. */
const floating = new Set<number>();
// Counted from the load's time, as an entry an earlier load left still carries its layer's id.
let ids = Date.now(),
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
let returned = false;
/** Whether what shows now is being gone back to, so it is drawn whole at once rather than coming in. */
export const returning = () => returned;
/** Has what shows until the next paint count as gone back to. */
export const returns = () => {
  returned = true;
  afterPaint(() => (returned = false));
};
const resume = () => {
  while (deferred.length && !popping && !leaving) deferred.shift()!();
};
const afterPops = (run: () => void) => (popping || leaving ? deferred.push(run) : run());

const address = () => location.pathname + location.search + location.hash;
/** The address the router shows, which a layer's entry may have moved on from. */
let here = address();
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
};
/** Whether history stands on the entry of a layer that has gone. */
const lost = () => {
  const { layer, stray } = history.state ?? {};
  return !!stray || (layer !== undefined && !entries.includes(layer));
};
// A layer's entry outlives its layer across a reload: marked `stray`, its address swaps home on
// close rather than stepping back onto itself, and the next layer to open takes it over.
if (history.state?.layer !== undefined)
  history.replaceState({ ...history.state, layer: undefined, pushed: false, stray: true }, "");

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
      // Entries of layers closed before a reload can lie one beneath another.
      if (lost()) return skipEntry();
      sync();
      resume();
      return;
    }
    // One left open on the entry history returns to, as a selection is, stays.
    for (const [close, depth] of loose) if (depth !== history.state?._depth) close();
    const at = entries.at(-1);
    const gone = lost();
    // The entry of a layer closed before a reload may lie beneath the top one, as a phone's menu
    // does beneath what it opened: Back onto it closes the top one on its way past.
    const beneath = gone && at !== undefined && (history.state?.level ?? 0) < (levels.get(at) ?? 0);
    if (gone && !beneath) {
      e.stopImmediatePropagation();
      skipEntry();
      return;
    }
    if (at === undefined) {
      here = address();
      returns();
      const keys: string[] = history.state?.reopen ?? [];
      const floats: number[] = history.state?.floats ?? [];
      // Once the router has read this pop.
      setTimeout(() => {
        for (const id of floats) {
          if (!floating.delete(id) || !open.has(id)) continue;
          entries.push(id);
          levels.set(id, (history.state?.level ?? 0) + 1);
          history.pushState({ ...history.state, layer: id, level: levels.get(id) }, "");
        }
        keys.forEach((key) => reopens.get(key)?.());
      });
      return;
    }
    e.stopImmediatePropagation();
    entries.pop();
    if (beneath) skipEntry();
    else sync();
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
 * Lists a layer among those `showing` while `on` holds, when it has a way to open again: called
 * from what outlives the layer, as its owner does a layer that unmounts when it closes.
 */
export function useReopen(on: () => boolean, reopen?: () => void) {
  if (!reopen) return;
  const key = `${++ids}`;
  let drop: ReturnType<typeof setTimeout> | undefined;
  reopens.set(key, reopen);
  onCleanup(() => {
    clearTimeout(drop);
    showing.delete(key);
    reopens.delete(key);
  });
  createEffect(on, (shown) => {
    if (!shown) return;
    clearTimeout(drop);
    drop = undefined;
    showing.add(key);
    // A moment later: a link's press may close the layer before the router sets out.
    return () => {
      drop = setTimeout(() => {
        drop = undefined;
        showing.delete(key);
      }, 100);
    };
  });
}

/**
 * Adds an entry for a layer while `on` holds; Back then calls `close`. A layer with its own address
 * (`at`, such as "/browse/civitai") shows it while on top, so a reload or a shared link opens it
 * again, over the page its entry says it was `under`. iOS, which takes no entry, shows the address
 * on its one. Given `reopen`, it opens again when history returns to the page a link inside it left.
 */
export function useBack(
  on: () => boolean,
  close: () => void,
  at?: () => string | undefined,
  reopen?: () => void,
) {
  let layer: number | undefined;
  useReopen(on, reopen);
  if (ios)
    createEffect(
      () => (on() ? at?.() : undefined),
      (own) => {
        if (!own) return;
        history.replaceState({ ...history.state, under: here }, "", own);
        return () => history.replaceState({ ...history.state, under: undefined }, "", here);
      },
    );
  createEffect(on, (shown) => {
    if (!shown || ios) return;
    const id = (layer = ++ids);
    open.set(id, close);
    const push = () => {
      if (!open.has(id)) return;
      entries.push(id);
      const own = at?.();
      const stray = !!history.state?.stray;
      const level = (history.state?.level ?? 0) + (stray ? 0 : 1);
      levels.set(id, level);
      history[stray ? "replaceState" : "pushState"](
        { ...history.state, stray: undefined, layer: id, level, ...(own && { under: here }) },
        "",
        own,
      );
      if (own) addresses.set(id, address());
    };
    // A step back still under way, as from the menu that opened this, would take the entry with it.
    if (popping) deferred.push(push);
    else push();
    return () => {
      layer = undefined;
      addresses.delete(id);
      levels.delete(id);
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

/** As `useBack`, for menus, popups and modes: on desktop they take no entry. */
export function useDismiss(on: () => boolean, close: () => void, reopen?: () => void) {
  useReopen(() => on() && desktop(), reopen);
  createEffect(
    () => on() && desktop(),
    (shown) => {
      if (!shown) return;
      loose.set(close, history.state?._depth);
      return () => loose.delete(close);
    },
  );
  useBack(() => on() && !desktop(), close, undefined, reopen);
}

/** Steps back off the entry just stepped onto, unseen by the router: one whose view has gone. */
export function skipEntry() {
  popping++;
  history.go(-1);
}

/**
 * Wraps the router's history writes; a write waits for our pending pops. A push first steps off the
 * layers' entries, leaving on the page's entry the layers to open again there.
 */
export function routeChange(to: LocationChange, write: (to: LocationChange) => void) {
  let reopen: string[] | undefined, floats: number[] | undefined;
  afterPops(function run() {
    const replace = !!to.replace || ios;
    if (!replace && entries.length) {
      floats = [...entries];
      for (const id of floats) floating.add(id);
      reopen = toReopen();
      popping++;
      history.go(-entries.length);
      entries.length = 0;
      deferred.unshift(run);
      return;
    }
    const layer = entries.length > 0 && history.state?.layer === entries.at(-1);
    if (!replace) {
      reopen ??= toReopen();
      history.replaceState(
        { ...history.state, floats, reopen: reopen.length ? reopen : undefined },
        "",
      );
    }
    const {
      bag,
      floats: floated,
      layer: at,
      level,
      pushed,
      reopen: kept,
      stray,
      trail = [],
    } = history.state ?? {};
    write({
      ...to,
      replace,
      scroll: false,
      state: {
        ...(ios && {
          trail: to.replace ? trail : [...trail, { at: here, bag, reopen: toReopen() }].slice(-20),
        }),
        // What the entry keeps (`lib/history/entry.ts`) stays with it.
        ...(to.replace && { bag }),
        ...(to.state as object),
        pushed: !ios && (!to.replace || !!pushed),
        ...(replace && { floats: floated, reopen: kept, stray, level }),
        ...(layer && { layer: at }),
      },
    });
    setOut = [];
    here = address();
  });
}

/**
 * Adds an entry carrying `state`, as a route push would; Back leaves it. It is at this address, or at
 * `value` for a reload to open, as the router shows nothing of it.
 */
export const pushEntry = (state: object, value = address()) =>
  routeChange({ value, state }, (to) =>
    history[to.replace ? "replaceState" : "pushState"](to.state, "", to.value),
  );

/** How iOS returns to an address on its trail, which the app's shell gives: a replace carrying `state`. */
let goBack: (to: string, state: object) => void = () => {};
export const returnsWith = (go: typeof goBack) => (goBack = go);

/**
 * Leaves the current entry, and any layers over it, when it carries `mark`: back to where Studio
 * opened it from. Otherwise `home` swaps it for its home address. iOS, whose entry took the place
 * of the one it was opened from, swaps it for the last address on its trail, or else for `home`.
 */
export function leave(home: () => void, mark = "pushed") {
  afterPops(() => {
    if (stepping) return;
    const trail: { at: string; bag?: string; reopen: string[] }[] =
      (ios && history.state?.trail) || [];
    const last = mark === "pushed" && trail.at(-1);
    if (last) {
      returns();
      goBack(last.at, { trail: trail.slice(0, -1), bag: last.bag });
      return void setTimeout(() => last.reopen.forEach((key) => reopens.get(key)?.()));
    }
    if (ios || !history.state?.[mark]) {
      returns();
      return home();
    }
    // An address takes the layers over it along; layers left open over anything else keep it.
    if (mark !== "pushed" && entries.length) return;
    const n = entries.length + 1;
    entries.length = 0;
    stepping = true;
    setDeparting(true);
    history.go(-n);
  });
}
