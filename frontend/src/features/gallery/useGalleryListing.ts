import {
  type InfiniteData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { comparisonMemberIds } from "../../../../shared/compare";
import type { MediaItem } from "../../../../shared/media";
import { terminalStatuses } from "../../../../shared/queue";
import type { QueueJob } from "../../types";
import { useFailureBanner } from "../../ui/useFailureBanner";
import { comparisonMembersQuery } from "../compare/queries";
import { queueQuery } from "../generation/Queue";
import { emptyGalleryFilters } from "./GalleryFilters";
import { mediaDay } from "./mediaLabels";
import { mediaIdentity } from "./mediaSource";
import {
  type GalleryDate,
  type GalleryPageParam,
  type GalleryResultsPage,
  galleryArrivalsQuery,
  galleryCollectionCountsQuery,
  galleryKey,
  galleryListingKey,
  galleryPage,
  galleryQuery,
  galleryTimelineQuery,
  galleryViewCountsQuery,
  prefetchGalleryHome,
} from "./queries";
import type { useGalleryRoute } from "./useGalleryRoute";
import { viewerPathId } from "./viewerLink";

export function useGalleryListing({
  acknowledge,
  acknowledged,
  chat,
  countsWanted,
  filters,
  itemId,
  kind,
  leftAt,
  query,
  routeView,
  search,
  setFocusItem,
  setId,
  showWork,
  similar,
  sort,
  state,
  strictness,
  turn,
}: ReturnType<typeof useGalleryRoute>) {
  const client = useQueryClient();
  // The queue owns the cadence. The gallery reads again for status changes and visible
  // in-progress previews, never for an unchanged idle reply.
  const selectGalleryJobs = useCallback(
    (data: { jobs: QueueJob[] }) => {
      const foreground = data.jobs.filter(
        (job) => !job.dream && (job.input?.kind ?? job.input?.type ?? "image") === kind,
      );
      return {
        key: foreground.map((job) => `${job.id}:${job.status}`).join(),
        active: foreground.some((job) => !terminalStatuses.has(job.status)),
        completed: foreground
          .filter((job) => job.status === "completed")
          .flatMap((job) => job.items.filter((item) => item.status === "done")),
        retried: foreground
          .filter((job) => job.galleryAt)
          .map((job) => `${job.id}:${job.status}`)
          .join(),
      };
    },
    [kind],
  );
  const { data: jobs, dataUpdatedAt: queueUpdatedAt } = useQuery({
    ...queueQuery,
    select: selectGalleryJobs,
  });
  const listing = useMemo(
    () =>
      ({
        search,
        kind,
        filters,
        similar,
        strictness,
        setId,
        chat,
        turn,
        sort,
        tiles: true,
      }) as const,
    [search, kind, filters, similar, strictness, setId, chat, turn, sort],
  );
  const scope = useMemo(() => JSON.stringify(galleryListingKey(listing)), [listing]);
  const byDay = !similar && sort !== "liked" && sort !== "disliked";
  const [jump, setJump] = useState<{ scope: string; date: GalleryDate }>();
  if (jump && jump.scope !== scope) setJump(undefined);
  const jumpDate = jump?.scope === scope && byDay ? jump.date : undefined;
  const date = jumpDate?.cursor ? jumpDate : undefined;
  const jumpToDate = useCallback(
    (date: GalleryDate) => {
      setFocusItem(null);
      setJump({ scope, date });
    },
    [scope, setFocusItem],
  );
  const listingQuery = useMemo(() => galleryQuery(listing, date?.cursor), [listing, date?.cursor]);
  const listingKey = listingQuery.queryKey;
  const gallery = useInfiniteQuery({
    ...listingQuery,
    enabled: !routeView,
    // Search and filter changes keep the current results until the new ones arrive; switching
    // between Images and Videos never shows the other mode's results.
    placeholderData: (previous, query) => (query?.queryKey[2] === kind ? previous : undefined),
    // Queue changes and a cached route entry refresh the head while retaining loaded pages.
    refetchOnWindowFocus: false,
    staleTime: Infinity,
  });
  // The tiles only need one page. Let it arrive before requesting summaries of the listing.
  const listingReady =
    !routeView && gallery.isSuccess && !gallery.isPlaceholderData && query === search;
  useEffect(() => {
    if (!listingReady) return;
    const warm = () =>
      prefetchGalleryHome(client, kind === "image" ? "video" : "image", sort, {
        chat,
        collectionFilters: state?.collectionFilters,
        set: setId,
        turn,
      });
    if (window.requestIdleCallback) {
      const idle = window.requestIdleCallback(warm, { timeout: 1000 });
      return () => window.cancelIdleCallback(idle);
    }
    const idle = setTimeout(warm);
    return () => clearTimeout(idle);
  }, [chat, client, kind, listingReady, setId, sort, state?.collectionFilters, turn]);
  const arrivals =
    useQuery({
      ...galleryArrivalsQuery(listing, leftAt),
      enabled: listingReady && !!leftAt && !acknowledged && !itemId && !similar,
    }).data && !acknowledged;
  const timeline = useQuery({ ...galleryTimelineQuery(listing), enabled: listingReady && byDay });
  const historical = Boolean(
    date && (gallery.isPlaceholderData || gallery.data?.pages[0]?.previousCursor !== ""),
  );
  // Query ownership deduplicates overlapping signals and cancels reads on account changes or
  // optimistic media mutations. Refreshes keep loaded pages and their continuation cursors.
  const refreshKey = useMemo(
    () => [...galleryKey, "refresh", ...listingKey.slice(1)],
    [listingKey],
  );
  const listingScope = useMemo(() => JSON.stringify(listingKey), [listingKey]);
  const [arrived, setArrived] = useState<{ scope: string; count: number }>();
  if (arrived && arrived.scope !== listingScope) setArrived(undefined);
  const incoming = arrived?.scope === listingScope ? arrived.count : 0;
  const refresh = useQuery({
    queryKey: refreshKey,
    enabled: false,
    queryFn: async ({ signal }) => {
      const held =
        client.getQueryData<InfiniteData<GalleryResultsPage, GalleryPageParam>>(listingKey);
      const known = new Set(held?.pages.flatMap((page) => page.items.map(mediaIdentity)));
      const first = await galleryPage(listing, "", signal);
      // If more than a page arrived while away, bridge to the held results sequentially so no
      // matches disappear between the fresh first page and the old continuation cursor.
      let edge = first;
      while (
        known.size &&
        edge.hasMore &&
        !edge.items.some((item) => known.has(mediaIdentity(item)))
      ) {
        edge = await galleryPage(listing, edge.nextCursor, signal);
        first.items.push(...edge.items);
      }
      if (signal.aborted) return first;
      const cancelled = new Set(
        client
          .getQueryData(queueQuery.queryKey)
          ?.jobs.flatMap((job) => (job.status === "cancelled" ? [job.id] : [])),
      );
      const wasCancelled = (item: MediaItem) =>
        item.status === "pending" && !!item.jobId && cancelled.has(item.jobId);
      if (cancelled.size) first.items = first.items.filter((item) => !wasCancelled(item));
      // The gallery holds new arrivals while scrolled down. An open viewer can navigate to them.
      const fresh = first.items.findIndex((item) => known.has(mediaIdentity(item)));
      const top = document.querySelector("[data-gallery-view]")?.getBoundingClientRect().top;
      const viewing = viewerPathId(window.location.pathname);
      if (!viewing && fresh > 0 && top !== undefined && top < 0) {
        first.items = first.items.slice(fresh);
        setArrived({ scope: listingScope, count: fresh });
      } else setArrived(undefined);
      client.setQueryData<InfiniteData<GalleryResultsPage, GalleryPageParam>>(
        listingKey,
        (data) => {
          if (!data) return data;
          const slots = new Set(first.items.map(mediaIdentity));
          const completed = new Set(
            first.items.flatMap((item) =>
              item.status === "done" && item.jobId ? [item.jobId] : [],
            ),
          );
          const keep = (item: MediaItem) =>
            !slots.has(mediaIdentity(item)) &&
            !wasCancelled(item) &&
            !(item.status === "pending" && item.jobId && completed.has(item.jobId));
          const { totalApprox } = first;
          return {
            ...data,
            pages: data.pages.map((page, index) => {
              const items = page.items.filter(keep);
              // Later pages keep their identity unless the fresh head took one of their items.
              if (index)
                return items.length === page.items.length && page.totalApprox === totalApprox
                  ? page
                  : { ...page, totalApprox, items };
              return {
                ...page,
                ...(!page.items.length && data.pages.length === 1
                  ? { hasMore: first.hasMore, nextCursor: first.nextCursor }
                  : {}),
                totalApprox,
                items: [...first.items, ...items],
              };
            }),
          };
        },
      );
      return first;
    },
  });
  useFailureBanner(refresh.error);
  const { refetch: readFirst } = refresh;
  const pendingFirst = useRef<{ key: typeof listingKey; retry: boolean } | null>(null);
  const refreshFirst = useCallback(
    (retry = false) => {
      // A date jump can skip thousands of items. Never bridge from the newest page to that window.
      if (routeView || (historical && !retry)) return;
      retry ||= pendingFirst.current?.key === listingKey && pendingFirst.current.retry;
      if (
        client.isFetching({ queryKey: listingKey, exact: true }) ||
        client.isFetching({ queryKey: refreshKey, exact: true })
      ) {
        pendingFirst.current = { key: listingKey, retry };
        return;
      }
      pendingFirst.current = null;
      if (!client.getQueryData(listingKey)) return;
      // A retry can replace a slot anywhere. Other sorts can move an item across page boundaries.
      if (retry || sort !== "newest") {
        void client.invalidateQueries({ queryKey: listingKey, exact: true });
        return;
      }
      void readFirst({ cancelRefetch: false });
    },
    [client, historical, listingKey, readFirst, refreshKey, routeView, sort],
  );

  const seen = useRef<{
    key: typeof listingKey;
    view: typeof routeView;
    jobs?: string;
    retried?: string;
    previewAt: number;
  }>(null);
  const previewAt = showWork && jobs?.active && sort === "newest" ? queueUpdatedAt : 0;
  const jobKey = jobs?.key;
  const retried = jobs?.retried;
  const listingBusy = gallery.isFetching || refresh.isFetching;
  useEffect(() => {
    const previous = seen.current;
    const changedScope = previous?.key !== listingKey;
    const changedQueue = !changedScope && previous.jobs !== undefined && previous.jobs !== jobKey;
    const changedRetry =
      !changedScope && previous.retried !== undefined && previous.retried !== retried;
    const previewDue = !changedScope && previewAt > 0 && previewAt - previous.previewAt >= 3000;
    seen.current = {
      key: listingKey,
      view: routeView,
      jobs: jobKey,
      retried,
      previewAt: changedScope || previewDue || changedQueue ? previewAt : previous.previewAt,
    };
    if (changedScope) pendingFirst.current = null;
    const cachedEntry =
      !routeView &&
      (changedScope || previous.view) &&
      !listingBusy &&
      client.getQueryData(listingKey);
    const pending = !listingBusy && pendingFirst.current?.key === listingKey;
    if (cachedEntry || changedQueue || changedRetry || previewDue || pending)
      refreshFirst(changedRetry);
  }, [client, jobKey, listingBusy, listingKey, previewAt, refreshFirst, retried, routeView]);

  // Held new results join when the viewer opens or the gallery's top comes back into view.
  useEffect(() => {
    if (!incoming) return;
    if (itemId) {
      refreshFirst();
      return;
    }
    const join = () => {
      const top = document.querySelector("[data-gallery-view]")?.getBoundingClientRect().top;
      if (top === undefined || top >= 0) refreshFirst();
    };
    window.addEventListener("scroll", join, { passive: true });
    return () => window.removeEventListener("scroll", join);
  }, [incoming, itemId, refreshFirst]);
  // Results that arrived while away need no jump once the newest-first top is in view.
  useEffect(() => {
    if (!arrivals || sort !== "newest" || date) return;
    const seen = () => {
      const top = document.querySelector("[data-gallery-view]")?.getBoundingClientRect().top;
      if (top !== undefined && top >= 0) acknowledge();
    };
    seen();
    window.addEventListener("scroll", seen, { passive: true });
    return () => window.removeEventListener("scroll", seen);
  }, [arrivals, sort, date, acknowledge]);
  const completed = useMemo(
    () => new Map(jobs?.completed.map((item) => [mediaIdentity(item), item])),
    [jobs?.completed],
  );
  const hasFilters =
    JSON.stringify(filters) !== JSON.stringify(emptyGalleryFilters) || Boolean(similar);
  // The queue already has the saved record. Replace a listed slot in place while the gallery
  // refresh applies search, filters and pagination.
  const canUpdateSlots =
    sort === "newest" && !hasFilters && !search && !setId && !chat && !gallery.isPlaceholderData;
  const loaded = useMemo(
    () =>
      gallery.data?.pages.flatMap((page) =>
        canUpdateSlots && completed.size
          ? page.items.map((item) =>
              item.status === "pending" ? (completed.get(mediaIdentity(item)) ?? item) : item,
            )
          : page.items,
      ) || [],
    [canUpdateSlots, completed, gallery.data],
  );
  // A day may disappear after the index was read. Return to the listing if its seek has no items.
  const { refetch: refreshTimeline } = timeline;
  useEffect(() => {
    if (!date || gallery.isPlaceholderData || !gallery.isSuccess || loaded.length) return;
    setJump(undefined);
    void refreshTimeline();
  }, [date, gallery.isPlaceholderData, gallery.isSuccess, loaded.length, refreshTimeline]);
  // A tab left open can begin receiving results on a new local date without ever refocusing.
  const head = gallery.data?.pages[0]?.items.find((item) => item.status === "done");
  const headDay = head && mediaDay(head);
  const observedDay = useRef("");
  useEffect(() => {
    if (!headDay || !byDay || historical || sort !== "newest" || gallery.isPlaceholderData) return;
    const key = JSON.stringify([scope, headDay]);
    const days = timeline.data?.days;
    if (!days || observedDay.current === key) return;
    observedDay.current = key;
    if (!days.some(({ day }) => day === headDay)) void refreshTimeline();
  }, [
    byDay,
    gallery.isPlaceholderData,
    headDay,
    historical,
    refreshTimeline,
    scope,
    sort,
    timeline.data,
  ]);
  // A linked item not on a loaded page is read on its own; one that leaves the gallery while
  const total = gallery.data?.pages.at(-1)?.totalApprox;
  // Reconciled only when the listing or the shown item changes, not on every gallery render.
  // The query the shown results answer, and whether they are uploads: placeholder results still
  // answer the previous one, and keep its heading until the new ones arrive.
  const [results, setResults] = useState({ key: listingScope, uploads: filters.uploads });
  if (!gallery.isPlaceholderData && results.key !== listingScope)
    setResults({ key: listingScope, uploads: filters.uploads });
  const resultsKey = results.key;
  const counts = useQuery({ ...galleryViewCountsQuery(kind), enabled: countsWanted }).data;
  const collectionCounts = useQuery({
    ...galleryCollectionCountsQuery(kind),
    enabled: countsWanted,
  }).data;
  const comparisons = useQuery({
    ...comparisonMembersQuery,
    enabled: countsWanted,
  }).data?.comparisons;
  const comparisonMembers = useMemo(() => comparisonMemberIds(comparisons ?? []), [comparisons]);

  return {
    acknowledge,
    arrivals,
    byDay,
    collectionCounts,
    comparisonMembers,
    comparisons,
    counts,
    completed,
    date,
    gallery,
    hasFilters,
    historical,
    incoming,
    jumpDate,
    jumpToDate,
    listing,
    listingKey,
    listingReady,
    listingScope,
    loaded,
    refreshFirst,
    results,
    resultsKey,
    scope,
    setJump,
    timeline,
    total,
  };
}
