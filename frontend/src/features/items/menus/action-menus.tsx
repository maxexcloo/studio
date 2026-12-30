import {
  createMemo,
  createSignal,
  getOwner,
  isDisposed,
  type Owner,
  runWithOwner,
  untrack,
} from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import type { MenuItem } from "../../../ui/menus/menu";
import { type Batch, shared } from "../../../ui/menus/menu-items";
import type { Options, useItemJobs } from "../runs/item-jobs";
import type { Mode } from "../runs/suggestions";

type Loaded = ReturnType<typeof import("./item-menus").useItemMenus>;
type Actions = ReturnType<typeof import("./actions").useItemActions>;
type ScreenRows = import("./actions").ScreenRows;
type Key = keyof Loaded["menus"];

/**
 * Sets hooks up in a component already mounted, in a memo of their own. Run straight in its owner,
 * one that reads data due a refresh would mark the component stale, and its next update would build
 * it again, closing its menus.
 */
const mountIn = <T,>(owner: Owner | null, hooks: () => T) =>
  untrack(runWithOwner(owner, () => createMemo(() => untrack(hooks))));

const PENDING: MenuItem[] = [shared({ label: "Loading…", disabled: true })];
/** How long an item shows before its suggestions are asked for, so paging past one asks nothing. */
export const PREPARE_AFTER = 500;

/**
 * The submenus of an item's actions, which stay out of the first page load: their definitions
 * (`item-menus.tsx`) load once the page is idle, or when a menu opens first, and an open menu fills
 * in as they arrive.
 */
export function useItemMenus(options: Options, jobs: ReturnType<typeof useItemJobs>) {
  const owner = getOwner();
  const [loaded, setLoaded] = createSignal<Loaded>();
  let started = false,
    // The item shown before the definitions arrived, whose suggestions are asked for once they do.
    shown: StoreMedia | undefined,
    // The menu about to open before they arrived, which gets its suggestions once they do.
    wanting: [Mode, StoreMedia] | undefined;
  const start = () => {
    if (started) return;
    started = true;
    import("./item-menus").then(
      (mod) => {
        if (owner && isDisposed(owner)) return;
        const menus = mountIn(owner, () => mod.useItemMenus(options, jobs));
        setLoaded(() => menus);
        if (shown) menus.prepare(shown);
        if (wanting) menus.want(...wanting);
      },
      // The next menu to open tries again.
      () => (started = false),
    );
  };
  if ("requestIdleCallback" in window) requestIdleCallback(start);
  else setTimeout(start);
  const menu =
    <K extends Key>(key: K) =>
    (...of: Parameters<Loaded["menus"][K]>): MenuItem[] => {
      const l = loaded();
      if (!l) return (start(), PENDING);
      return (l.menus[key] as (...of: Parameters<Loaded["menus"][K]>) => MenuItem[])(...of);
    };

  return {
    menus: {
      animate: Object.assign(menu("animate"), {
        canCompose: (m: StoreMedia) => loaded()?.menus.animate.canCompose(m) ?? false,
        inComposer: (m: StoreMedia) => loaded()?.menus.animate.inComposer(m) ?? start(),
        canRunAll: (m: StoreMedia) => loaded()?.menus.animate.canRunAll(m) ?? false,
        runAll: (batch: Batch) => loaded()?.menus.animate.runAll(batch) ?? start(),
      }),
      // Edit in Composer, once the menus have loaded.
      edit: Object.assign(menu("edit"), {
        canCompose: (m: StoreMedia) => loaded()?.menus.edit.canCompose(m) ?? false,
        inComposer: (m: StoreMedia) => loaded()?.menus.edit.inComposer(m) ?? start(),
        reference: (items: StoreMedia[]) => loaded()?.menus.edit.reference(items) ?? start(),
      }),
      recreate: Object.assign(menu("recreate"), {
        defaultRun: (m: StoreMedia) => loaded()?.menus.recreate.defaultRun(m),
      }),
      // Whether the item has Upscale, and whether it can grow, until the menus load taken to be so.
      upscale: Object.assign(menu("upscale"), {
        available: (m: StoreMedia) =>
          m.kind !== "audio" && (loaded()?.menus.upscale.available(m) ?? true),
        grows: (m: StoreMedia) => m.kind !== "audio" && (loaded()?.menus.upscale.grows(m) ?? true),
        runDefault: (m: StoreMedia) => loaded()?.menus.upscale.runDefault(m) ?? start(),
      }),
      discover: menu("discover"),
    },
    /** Asks for an item's suggestions as its Animate, Edit or Recreate menu is about to open. */
    want: (mode: Mode, m: StoreMedia) => {
      const l = loaded();
      if (l) return l.want(mode, m);
      wanting = [mode, m];
      start();
    },
    /** Asks ahead for the suggestions of the item now shown. */
    prepare: (m: StoreMedia) => {
      const l = loaded();
      if (l) return l.prepare(m);
      shown = m;
      start();
    },
  };
}

/**
 * An item's context menu rows, whose definitions (`actions.tsx`) stay out of the first page load
 * as its submenus do: they load once the page is idle, or when a menu opens first.
 */
export function useItemContext(options: Options) {
  const owner = getOwner();
  const [loaded, setLoaded] = createSignal<Actions>();
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    import("./actions").then(
      (mod) => {
        if (owner && isDisposed(owner)) return;
        setLoaded(() => mountIn(owner, () => mod.useItemActions(options)));
      },
      () => (started = false),
    );
  };
  if ("requestIdleCallback" in window) requestIdleCallback(start);
  else setTimeout(start);
  return (m: StoreMedia, screen?: ScreenRows): MenuItem[] =>
    loaded()?.context(m, screen) ?? (start(), PENDING);
}
