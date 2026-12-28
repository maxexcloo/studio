import { useLocation } from "@solidjs/router";
import { createEffect, createSignal, untrack } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import type { MediaFilter } from "../../data/core";
import { leave } from "../../lib/back";
import { useAppNavigate } from "../../lib/navigate";
import { GALLERIES, type Kind } from "../gallery/state";

type Item = Pick<StoreMedia, "id" | "kind">;
/** A viewer opened away from its gallery page: that page's address, and the ids it pages through. */
type ViewerScope = { from: string; ids: number[] };

// Every tile of a long chat links through the same few hundred ids, so each list is joined once.
const joined = new WeakMap<number[], string>();
const idList = (ids: number[]) => {
  let list = joined.get(ids);
  if (list === undefined) joined.set(ids, (list = ids.join(",")));
  return list;
};

/**
 * An item's viewer route, which opens over its gallery page; opened from elsewhere, it keeps that
 * page underneath, pages through the ids given in their order and closes back to it.
 */
export const viewerPath = (m: Item, scope?: ViewerScope) =>
  `${GALLERIES[m.kind as Kind]}/${m.id}${scope ? `?from=${scope.from}&ids=${idList(scope.ids)}` : ""}`;

/** The scope a viewer route was opened with. Every card of a long chat asks as the address moves, so the last is kept. */
let read: { search: string; scope: ViewerScope | undefined } | undefined;
export const viewerScope = (search: string): ViewerScope | undefined => {
  if (read?.search === search) return read.scope;
  const p = new URLSearchParams(search),
    from = p.get("from");
  const scope = from
    ? { from, ids: (p.get("ids") ?? "").split(",").filter(Boolean).map(Number) }
    : undefined;
  read = { search, scope };
  return scope;
};
/** The page's address, which stays the one a viewer opened over while it is open. */
export const pagePath = (location: { pathname: string; search: string }) =>
  viewerScope(location.search)?.from ?? location.pathname;
/** Where a viewer closes to: the page it was opened from, else the item's gallery page. */
const viewerHome = (kind: string, scope?: ViewerScope) => scope?.from ?? GALLERIES[kind as Kind];
/** A scope's items. */
export const scopeFilter = (scope?: ViewerScope): MediaFilter | undefined =>
  scope && { id: scope.ids.map(String) };

/**
 * The items a viewer's bar offers Accept on, and what accepting one does: the page it opened over
 * holds them back from the gallery, as Dream does its discards.
 */
export const [acceptable, setAcceptable] = createSignal<
  { ids: number[]; accept: (id: number) => unknown } | undefined
>(undefined, { ownedWrite: true });

/**
 * How to accept the waiting card Dream's deck holds an item in, which collecting the item does; none
 * for an item no card holds. Dream sets it while its deck is mounted.
 */
export const [keeping, setKeeping] = createSignal<
  ((id: number) => (() => Promise<boolean>) | undefined) | undefined
>(undefined, { ownedWrite: true });

/** What a tile knew of the item it opened, which the viewer shows until the item's record arrives. */
export const opening = new Map<number, Pick<StoreMedia, "id" | "kind" | "width" | "height">>();

/** Whether an address is an item's viewer. */
export const isViewer = (pathname: string) => /^\/(images|videos|audio)\/\d/.test(pathname);

/**
 * Opens an item's viewer from wherever the user is: within an open viewer in place, keeping where
 * it was opened from; over a gallery page with its list; elsewhere over that page, paging through
 * `ids`, the item alone unless given, each with Accept when `accept` is. Its `href` is the address
 * it opens, for a link to it.
 */
export function useOpenViewer() {
  const navigate = useAppNavigate(),
    location = useLocation();
  const within = () => isViewer(location.pathname);
  const href = (m: Item, ids = [m.id]) => {
    const at = location.pathname;
    if (within()) return viewerPath(m, viewerScope(location.search));
    const gallery = /^\/(images|videos|audio)$|^\/create(\/|$)/.test(at);
    return viewerPath(m, gallery ? undefined : { from: at, ids });
  };
  const open = (m: Item, ids?: number[], accept?: (id: number) => unknown) => {
    if (!within()) setAcceptable(ids && accept && { ids, accept });
    navigate(href(m, ids), { replace: within(), scroll: false });
  };
  return Object.assign(open, { href });
}

const extended = new WeakMap<number[], string>();

/** Adds results that finish while a viewer is open over some of `ids` to the end of what it pages through. */
export function useExtendViewer(ids: () => number[]) {
  const navigate = useAppNavigate(),
    location = useLocation();
  // The address is followed too, so a result that finishes while the viewer is opening still joins.
  createEffect(
    () => [ids(), location.search] as const,
    ([all, search]) => {
      // Every card of a chat shares its list, which is checked once for each address.
      if (extended.get(all) === search) return;
      extended.set(all, search);
      const scope = viewerScope(search);
      if (!scope?.ids.length) return;
      const have = new Set(all);
      if (!scope.ids.every((id) => have.has(id))) return;
      const next = [...new Set([...scope.ids, ...all])];
      if (next.length === scope.ids.length) return;
      navigate(`${untrack(() => location.pathname)}?from=${scope.from}&ids=${next.join(",")}`, {
        replace: true,
        scroll: false,
      });
    },
  );
}

/** Closes a viewer to where it opened from. */
export const closeViewer = (
  navigate: (to: string, o: { replace: true; scroll?: boolean }) => void,
  kind: string,
  scope?: ViewerScope,
) => leave(() => navigate(viewerHome(kind, scope), { replace: true, scroll: false }));
