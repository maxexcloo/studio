import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";

import type { MediaItem } from "../../../../shared/media";
import { currentMedia, mediaIdentity, reconcileViewerItems } from "./mediaSource";
import { galleryItemQuery, viewerItemQuery } from "./queries";
import type { useGalleryListing } from "./useGalleryListing";
import type { useGalleryRoute } from "./useGalleryRoute";
import { usePendingRating } from "./useMediaRating";
import { viewerItemId, viewerPath } from "./viewerLink";

export function useGalleryViewer(
  {
    base,
    filters,
    itemId,
    latest,
    location,
    routerNavigate,
    setFocusItem,
    state,
  }: ReturnType<typeof useGalleryRoute>,
  {
    completed,
    date,
    gallery,
    listingKey,
    listingScope,
    loaded,
    total,
  }: ReturnType<typeof useGalleryListing>,
) {
  const client = useQueryClient();
  // shown stays until the viewer moves on.
  const listed = itemId
    ? loaded.find((candidate) => viewerItemId(candidate) === itemId || candidate.id === itemId)
    : undefined;
  const lastShown = useRef<MediaItem | null>(null);
  const retained =
    itemId &&
    lastShown.current &&
    (viewerItemId(lastShown.current) === itemId || lastShown.current.id === itemId)
      ? lastShown.current
      : null;
  const pendingRating = usePendingRating(listed?.id ?? retained?.id);
  // A dislike may remove the listing immediately. Until the write settles, keep the open item
  // with its new rating rather than reading it back from the server before the write lands.
  const link = useQuery({
    ...viewerItemQuery(itemId),
    enabled: Boolean(itemId && !listed && !gallery.isPending && pendingRating === undefined),
  });
  const selected = listed || (pendingRating === undefined ? link.data?.item : retained) || retained;
  const listedCurrent = selected && currentMedia(loaded, selected);
  const current =
    listedCurrent?.status === "pending"
      ? (completed.get(mediaIdentity(listedCurrent)) ?? listedCurrent)
      : listedCurrent;
  const shown =
    current && pendingRating !== undefined && pendingRating !== (current.rating ?? null)
      ? { ...current, rating: pendingRating ?? undefined }
      : current;
  const needsFullItem = Boolean(listed && shown?.status === "done");
  const full = useQuery({
    ...galleryItemQuery(shown?.id || ""),
    enabled: needsFullItem,
  });
  const fullItem = full.data?.item;
  const viewerItem = useMemo(
    () =>
      fullItem && shown
        ? {
            ...fullItem,
            rating: shown.rating,
            viewed: shown.viewed,
            upscale: shown.upscale,
            upscaleActive: shown.upscaleActive,
          }
        : shown || selected,
    [fullItem, selected, shown],
  );
  lastShown.current = shown;
  // The address names the shown item by its permanent number, in its own kind's gallery.
  const shownPath = shown && viewerPath(shown);
  useEffect(() => {
    if (!shownPath || shownPath === location.pathname) return;
    void routerNavigate(shownPath, { replace: true, state: location.state });
  }, [shownPath, location.pathname, location.state, routerNavigate]);
  const viewerOrder = useRef<{
    scope: string;
    items: MediaItem[];
    retained: Map<string, MediaItem>;
    total?: number;
  } | null>(null);
  const order = useMemo(() => {
    if (!itemId) return (viewerOrder.current = null);
    const previous = viewerOrder.current;
    const retained = new Map(previous?.scope === listingScope ? previous.retained : []);
    // Dislike hides the current tile, but it remains a neighbour until this viewer closes.
    if (shown) retained.set(mediaIdentity(shown), shown);
    for (const candidate of loaded) retained.delete(mediaIdentity(candidate));
    const next =
      previous?.scope === listingScope
        ? reconcileViewerItems(previous.items, loaded, [...retained.values()])
        : loaded;
    const reset =
      previous?.scope !== listingScope ||
      !previous.items.length ||
      (shown && !next.some((item) => mediaIdentity(item) === mediaIdentity(shown)));
    return (viewerOrder.current = {
      scope: listingScope,
      items: reset ? loaded : next,
      retained,
      total: total ?? (reset ? undefined : previous.total),
    });
  }, [itemId, listingScope, loaded, shown, total]);
  const viewerItems = order?.items || loaded;
  const showItem = useCallback(
    (item: MediaItem) => {
      if (item.number && item.status === "done")
        client.setQueryData(
          viewerItemQuery(viewerItemId(item)).queryKey,
          (saved) => saved ?? { item },
        );
      void routerNavigate(viewerPath(item), {
        replace: true,
        state,
      });
    },
    [client, routerNavigate, state],
  );
  const closeViewer = useCallback(() => {
    if (latest.current.activeRouteKey !== location.key) return;
    if (state?.viewer) void routerNavigate(-1);
    else void routerNavigate(base, { replace: true, state });
    if (filters.viewed) void client.invalidateQueries({ queryKey: listingKey, exact: true });
  }, [location.key, state, base, routerNavigate, filters.viewed, client, listingKey]);
  // The viewer nearing the last loaded item loads the next page, so navigation carries on.
  const shownIndex = shown ? loaded.findIndex((item) => item.id === shown.id) : -1;
  const nearEnd = shownIndex >= 0 && loaded.length - shownIndex <= 3;
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = gallery;
  const nearStart = Boolean(date) && shownIndex >= 0 && shownIndex < 3;
  const { hasPreviousPage, isFetchPreviousPageError, fetchPreviousPage } = gallery;
  useEffect(() => {
    if (nearEnd && hasNextPage && !isFetching && !isFetchNextPageError) void fetchNextPage();
  }, [nearEnd, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage]);
  useEffect(() => {
    if (nearStart && hasPreviousPage && !isFetching && !isFetchPreviousPageError)
      void fetchPreviousPage();
  }, [nearStart, hasPreviousPage, isFetching, isFetchPreviousPageError, fetchPreviousPage]);

  function returnFocus(item: MediaItem) {
    const visible = new Set(loaded.map((candidate) => candidate.id));
    if (visible.has(item.id)) return setFocusItem(item.id);
    const index = viewerItems.findIndex(
      (candidate) => mediaIdentity(candidate) === mediaIdentity(item),
    );
    const neighbour =
      viewerItems.slice(index + 1).find((candidate) => visible.has(candidate.id)) ||
      viewerItems
        .slice(0, index)
        .reverse()
        .find((candidate) => visible.has(candidate.id));
    setFocusItem(neighbour?.id || null);
  }
  return {
    closeViewer,
    link,
    selected,
    viewerItem,
    viewerItems,
    itemLoading: needsFullItem && full.isPending,
    total: order?.total,
    showItem,
    returnFocus,
    pageRetry: {
      loading: isFetching,
      ...(hasPreviousPage &&
        isFetchPreviousPageError && {
          previous: () => void fetchPreviousPage({ cancelRefetch: false }),
        }),
      ...(hasNextPage &&
        isFetchNextPageError && {
          next: () => void fetchNextPage({ cancelRefetch: false }),
        }),
    },
  };
}
