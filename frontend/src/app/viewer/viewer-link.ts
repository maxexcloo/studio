import { useLocation } from "@solidjs/router";
import { createSignal } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { leave } from "../../lib/history/back";
import { useAppNavigate } from "../../lib/history/navigate";
import { onAccountReset } from "../../lib/saved/account-reset";
import { GALLERIES, type Kind } from "../gallery/gallery-state";

type Item = Pick<StoreMedia, "id" | "kind">;
/**
 * A viewer opened away from its gallery page: that page's address, and the ids it pages through, or
 * none for all that page keeps in `listing`.
 */
export type ViewerScope = { from: string; ids?: number[] };

/**
 * An item's viewer route, which opens over its gallery page; opened from elsewhere, it keeps that
 * page underneath, pages through what its scope names and closes back to it.
 */
export const viewerPath = (m: Item, scope?: ViewerScope) =>
  `${GALLERIES[m.kind as Kind]}/${m.id}${scope ? `?from=${scope.from}${scope.ids ? `&ids=${scope.ids.join(",")}` : ""}` : ""}`;

/** The scope a viewer route was opened with. Every thumbnail of its strip asks, so the last is kept. */
let read: { search: string; scope: ViewerScope | undefined } | undefined;
export const viewerScope = (search: string): ViewerScope | undefined => {
  if (read?.search === search) return read.scope;
  const p = new URLSearchParams(search),
    from = p.get("from");
  const scope = from
    ? { from, ids: p.get("ids")?.split(",").filter(Boolean).map(Number) }
    : undefined;
  read = { search, scope };
  return scope;
};
/** The page's address, which stays the one a viewer opened over while it is open. */
export const pagePath = (location: { pathname: string; search: string }) =>
  viewerScope(location.search)?.from ?? location.pathname;
/** Where a viewer closes to: the page it was opened from, else the item's gallery page. */
const viewerHome = (kind: string, scope?: ViewerScope) => scope?.from ?? GALLERIES[kind as Kind];

/**
 * Everything the page at `from` shows, in order, which a viewer opened there without ids of its own
 * pages through, however long it is and as it grows; undefined until known. Chat keeps its open
 * chat's here.
 */
export const [listing, setListing] = createSignal<
  { from: string; ids: () => number[] | undefined } | undefined
>(undefined, { ownedWrite: true });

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

/**
 * What Dream's deck calls a waiting comparison's side, by its item, which the viewer keeps on screen;
 * none for any other item. Dream sets it while its deck is mounted.
 */
export const [sideNames, setSideNames] = createSignal<
  ((id: number) => string | undefined) | undefined
>(undefined, { ownedWrite: true });

/**
 * The item the last viewer over another page showed, and that page's address: one that shows an
 * item at a time, as a comparison does, comes back to it once, then clears it.
 */
export const [lastShown, setLastShown] = createSignal<{ from: string; id: number } | undefined>(
  undefined,
  { ownedWrite: true },
);

/** What a tile knew of the item it opened, which the viewer shows until the item's record arrives. */
export const opening = new Map<number, Pick<StoreMedia, "id" | "kind" | "width" | "height">>();
onAccountReset(() => {
  opening.clear();
  setAcceptable(undefined);
  setLastShown(undefined);
  setListing(undefined);
});

/** The comparison an address opens, if it opens one. */
export const comparisonAt = (path = "") => Number(/^\/compare\/(\d+)/.exec(path)?.[1] ?? 0);

/** Whether an address is an item's viewer. */
export const isViewer = (pathname: string) => /^\/(images|videos|audio)\/\d/.test(pathname);

/**
 * Opens an item's viewer from wherever the user is: within an open viewer in place, keeping where
 * it was opened from; over a gallery page with its list; elsewhere over that page, paging through
 * `ids`, each with Accept when `accept` is; without them, through the page's `listing` where it
 * keeps one, else the item alone. Its `href` is the address it opens, for a link to it.
 */
export function useOpenViewer() {
  const navigate = useAppNavigate(),
    location = useLocation();
  const within = () => isViewer(location.pathname);
  const href = (m: Item, ids?: number[]) => {
    const at = location.pathname;
    if (within()) return viewerPath(m, viewerScope(location.search));
    const gallery = /^\/(images|videos|audio)$|^\/create(\/|$)/.test(at);
    if (gallery) return viewerPath(m);
    return viewerPath(m, { from: at, ids: ids ?? (listing()?.from === at ? undefined : [m.id]) });
  };
  const open = (m: Item, ids?: number[], accept?: (id: number) => unknown) => {
    if (!within()) setAcceptable(ids && accept && { ids, accept });
    navigate(href(m, ids), { replace: within(), scroll: false });
  };
  return Object.assign(open, { href });
}

/** Closes a viewer to where it opened from. */
export const closeViewer = (
  navigate: (to: string, o: { replace: true; scroll?: boolean }) => void,
  kind: string,
  scope?: ViewerScope,
) => leave(() => navigate(viewerHome(kind, scope), { replace: true, scroll: false }));
