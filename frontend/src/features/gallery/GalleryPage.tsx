import { Alert, Button, Group, Stack, Title, VisuallyHidden } from "@mantine/core";
import { useDebouncedCallback } from "@mantine/hooks";
import {
  type InfiniteData,
  focusManager,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { ArrowLeft, ArrowUp } from "lucide-react";
import {
  type SetStateAction,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Link,
  type Location,
  Navigate,
  type NavigateFunction,
  type NavigateOptions,
  type To,
  useLocation,
  useNavigate,
} from "react-router";

import { comparisonMemberIds } from "../../../../shared/compare";
import type { GalleryFilterValues } from "../../../../shared/gallery-filters";
import type { GallerySort } from "../../../../shared/gallery-sort";
import type { MediaItem, MediaKind } from "../../../../shared/media";
import { loraName } from "../../../../shared/profiles";
import { terminalStatuses } from "../../../../shared/queue";
import { failure } from "../../api";
import type { QueueJob } from "../../types";
import { EmptyState } from "../../ui/EmptyState";
import { lazyLoaded } from "../../ui/lazyLoaded";
import { LoadingState } from "../../ui/LoadingState";
import { SelectToggle } from "../../ui/SelectToggle";
import { useFailureBanner } from "../../ui/useFailureBanner";
import { useHeldWhile } from "../../ui/useHeldWhile";
import { usePhone } from "../../ui/usePhone";
import { ViewMenu } from "../../ui/ViewMenu";
import { useAccount } from "../auth/AccountGate";
import { useRemembered } from "../auth/useRemembered";
import { chatConversationPath } from "../chat/links";
import { ComparisonList } from "../compare/ComparisonList";
import { comparisonMembersQuery } from "../compare/queries";
import { chipProps, iconChipProps } from "../generation/chip";
import { ComposerDock } from "../generation/ComposerDock";
import { useGenerationActions } from "../generation/GenerationProvider";
import { loraInfoQuery } from "../generation/LoraPicker";
import type { OpenComposerState } from "../generation/openComposer";
import { queueQuery } from "../generation/Queue";
import { preferencesQuery } from "../settings/accountPreferences";
import { ChatSetPicker } from "./ChatSetPicker";
import { type CollectionReturn, GalleryCollections } from "./GalleryCollections";
import { ShowToggles, emptyGalleryFilters } from "./GalleryFilters";
import { GalleryImport, droppedFiles, useGalleryUpload } from "./GalleryImport";
import { GallerySelectionBar } from "./GallerySelectionBar";
import { GalleryMediaToolbar } from "./GalleryToolbar";
import { MediaViewer } from "./lazyMedia";
import { MediaGrid } from "./MediaGrid";
import { mediaDay, mediaProfileName, mediaTitle, variantDifferences } from "./mediaLabels";
import { currentMedia, mediaIdentity, reconcileViewerItems } from "./mediaSource";
import { MediaTileActions } from "./MediaTileActions";
import { MorePages } from "./MorePages";
import {
  type CollectionGroup,
  type GalleryDate,
  type GalleryPageParam,
  type GalleryResultsPage,
  galleryArrivalsQuery,
  galleryCollectionCountsQuery,
  galleryItemQuery,
  galleryKey,
  galleryListingKey,
  galleryPage,
  galleryQuery,
  galleryTimelineQuery,
  galleryViewCountsQuery,
  prefetchGalleryHome,
  viewerItemQuery,
} from "./queries";
import { useSavedViews } from "./SavedViews";
import {
  type SimilarStrictness,
  similarChipLabels,
  similarStrictnessOptions,
  useSimilarStrictness,
} from "./similarStrictness";
import { useGalleryDeparture } from "./useGalleryDeparture";
import { useGallerySelection } from "./useGallerySelection";
import { usePendingRating, useRate } from "./useMediaRating";
import { useTryAgain } from "./useTryAgain";
import {
  type GalleryRouteView,
  type GalleryState,
  galleryKind,
  galleryPath,
  galleryRouteView,
  galleryViewPath,
  isCollectionView,
  viewerItemId,
  viewerPath,
  viewerPathId,
} from "./viewerLink";

import toolbarClasses from "../../ui/PageToolbar.module.css";
import classes from "./GalleryPage.module.css";

type PageState = GalleryState &
  OpenComposerState & {
    compose?: boolean;
    /** Arrived from another mode and opened the unfiltered gallery. */
    home?: boolean;
    reviewQuery?: string;
    shareFailed?: boolean;
    viewer?: boolean;
    viewFrom?: string;
  };
/** A built-in view, or a saved one (`saved:` and its ID). */
type GalleryView = "gallery" | "uploads" | GalleryRouteView | `saved:${string}`;
const [GalleryReview] = lazyLoaded(() =>
  import("./GalleryReview").then((module) => module.GalleryReview),
);

/**
 * Links already shared (in chats too) carried the viewer's item and the gallery's state as query
 * parameters, and Videos once lived at /video; they move to the item's path and history state.
 * The installed app's share target still arrives as `?compose=1&shared=<id>`.
 */
function cleanLocation(location: Location) {
  const params = new URLSearchParams(location.search);
  const base = location.pathname === "/video" ? "/videos" : location.pathname;
  const item = params.get("item");
  // Browsers opened over the gallery keep their pages.
  const kept = new URLSearchParams(
    [...params].filter(([name]) => name === "civitai" || name === "redlib"),
  );
  const search = kept.size ? `?${kept}` : "";
  const state: PageState = { ...location.state };
  for (const name of ["chat", "q", "set", "shared", "show", "similar", "turn"] as const) {
    const value = params.get(name);
    if (value) state[name] = value;
  }
  if (params.get("compose") === "1") state.compose = true;
  if (params.get("shareFailed") === "1") state.shareFailed = true;
  return {
    pathname: item
      ? `${galleryPath(galleryKind(base) || "image")}/${encodeURIComponent(item)}`
      : base,
    search,
    state,
  };
}

export function GalleryPage({ activeRouteKey }: { activeRouteKey: string }) {
  const location = useLocation();
  const comparisons = galleryRouteView(location.pathname) === "comparisons";
  if ((location.search && !comparisons) || location.pathname === "/video") {
    const { pathname, search, state } = cleanLocation(location);
    if (pathname !== location.pathname || search !== location.search)
      return <Navigate to={{ pathname, search }} state={state} replace />;
  }
  return <Gallery activeRouteKey={activeRouteKey} />;
}

function Gallery({ activeRouteKey }: { activeRouteKey: string }) {
  const location = useLocation();
  const state = location.state as PageState | null;
  // The other views have their own addresses and leave the results listing idle.
  const routeView = galleryRouteView(location.pathname);
  const review = routeView === "review";
  const collection = state?.collection;
  const [collectionQueries, setCollectionQueries] = useState<Record<CollectionGroup, string>>({
    chats: "",
    sets: "",
  });
  const [browsingFilters, setBrowsingFilters] = useState<
    Record<CollectionGroup, GalleryFilterValues>
  >({
    chats: emptyGalleryFilters,
    sets: emptyGalleryFilters,
  });
  const [collectionReturn, setCollectionReturn] = useState<CollectionReturn>();
  const restoreCollection = useCallback(() => setCollectionReturn(undefined), []);
  const initialQuery = review ? (state?.reviewQuery ?? "") : "";
  const [queryText, setQueryText] = useState(initialQuery);
  const [searchText, setSearch] = useState(initialQuery);
  const homeEntry = useRef<string>(null);
  const enteringHome = state?.home && homeEntry.current !== location.key;
  const query = enteringHome ? "" : queryText;
  const search = enteringHome ? "" : searchText;
  const searchAfterTyping = useDebouncedCallback(setSearch, 250);
  const setQuery = useCallback(
    (value: string) => {
      setQueryText(value);
      if (value) searchAfterTyping(value);
      else {
        searchAfterTyping.cancel();
        setSearch("");
      }
    },
    [searchAfterTyping],
  );
  // useNavigate changes with the path, so with every viewer step; every target here is absolute.
  const navigate = useNavigate();
  const latestNavigate = useRef(navigate);
  latestNavigate.current = navigate;
  const routerNavigate = useCallback<NavigateFunction>(
    (to: To | number, options?: NavigateOptions) =>
      typeof to === "number" ? latestNavigate.current(to) : latestNavigate.current(to, options),
    [],
  );
  const kind = galleryKind(location.pathname) || "image";
  const { leftAt, acknowledged, acknowledge } = useGalleryDeparture(kind);
  const base = galleryPath(kind);
  const { changeKind, profiles } = useGenerationActions();
  useEffect(() => {
    changeKind(kind);
  }, [kind, changeKind]);
  const phone = usePhone();
  const preferences = useQuery(preferencesQuery).data?.preferences;
  const captions = preferences?.tileCaptions ?? false;
  const [savedFilters, setSavedFilters] = useRemembered("gallery-filters", emptyGalleryFilters);
  // Stable, so the views' memoised tiles and the composer render only when their own state
  // changes: the location changes with every step through the viewer.
  const latest = useRef({ location, state, activeRouteKey });
  latest.current = { location, state, activeRouteKey };
  const setCollectionFilters = useCallback(
    (update: SetStateAction<GalleryFilterValues>) => {
      const current = latest.current;
      const filters = current.state?.collectionFilters ?? emptyGalleryFilters;
      current.state = {
        ...current.state,
        collectionFilters: typeof update === "function" ? update(filters) : update,
      };
      void routerNavigate(current.location.pathname, { replace: true, state: current.state });
    },
    [routerNavigate],
  );
  const setFilters = collection ? setCollectionFilters : setSavedFilters;
  const filters = enteringHome
    ? emptyGalleryFilters
    : collection
      ? (state?.collectionFilters ?? emptyGalleryFilters)
      : savedFilters;
  const [sort, setSort] = useRemembered<GallerySort>("gallery-sort", "newest");
  useLayoutEffect(() => {
    if (!enteringHome) return;
    homeEntry.current = location.key;
    setQuery("");
    setFilters(emptyGalleryFilters);
  }, [enteringHome, location.key, setFilters, setQuery]);
  const [focusItem, setFocusItem] = useState<string | null>(null);
  // A caption tag in Details links here with `q`: it becomes the search and closes the viewer.
  const linkedQuery = state?.q;
  // The viewer's item (`/images/<id>`): opening one adds a history entry, so Back closes it, and
  // flipping through items replaces it.
  const itemId = viewerPathId(location.pathname);
  // A set link shows that MCP result set alone until its chip is removed.
  const setId = state?.set || "";
  // An MCP result link shows that chat's turn, or the whole chat (`show` "chat"), until its chip
  // is removed.
  const chat = state?.chat || "";
  const chatCollection = chat ? collection : undefined;
  const chatAddress = useAccount().data?.chatUrl && chatConversationPath(chat);
  const chatTurn = state?.turn || "";
  const turn = state?.show === "chat" ? "" : chatTurn;
  const showWork =
    !filters.uploads && Boolean(chat || setId || (preferences?.galleryWork ?? "none") !== "none");
  // Similar shows the gallery ranked by likeness to that image, within the filters, until its
  // chip is removed.
  const similar = state?.similar || "";
  const [strictness, setStrictness] = useSimilarStrictness();
  useLayoutEffect(
    () => () => {
      latest.current.activeRouteKey = "";
    },
    [],
  );
  const dropState = useCallback(
    (name: keyof PageState, replace = true) => {
      // Drops in one commit (the share target's `openComposer` and `shared`) build on each other.
      latest.current.state = { ...latest.current.state, [name]: undefined };
      void routerNavigate(latest.current.location.pathname, {
        replace,
        state: latest.current.state,
      });
    },
    [routerNavigate],
  );
  const shareFailed = state?.shareFailed;
  useEffect(() => {
    if (!shareFailed) return;
    failure("Studio couldn't add the shared file.");
    dropState("shareFailed");
  }, [shareFailed, dropState]);
  const removeSimilar = useCallback(() => dropState("similar", false), [dropState]);
  useEffect(() => {
    if (similar) window.scrollTo(0, 0);
  }, [similar]);
  useEffect(() => {
    if (linkedQuery === undefined) return;
    setQuery(linkedQuery);
    dropState("q");
  }, [linkedQuery, dropState, setQuery]);
  // `useOpenComposer`'s request to open the composer and focus its prompt is taken once, so a
  // reload doesn't repeat it; `compose` keeps the composer open through a reload until it closes.
  const [opening, setOpening] = useState("");
  const openRequest = state?.openComposer ? location.key : "";
  useEffect(() => {
    if (!openRequest) return;
    setOpening(openRequest);
    dropState("openComposer");
  }, [openRequest, dropState]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const client = useQueryClient();
  // Queue changes (new, finished or failed work) refresh the gallery at once; only active work
  // polls, for live previews; an idle gallery waits for the queue's own idle check.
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
  const jobs = useQuery({
    ...queueQuery,
    select: selectGalleryJobs,
  }).data;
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
    [scope],
  );
  const listingQuery = useMemo(() => galleryQuery(listing, date?.cursor), [listing, date?.cursor]);
  const listingKey = listingQuery.queryKey;
  const gallery = useInfiniteQuery({
    ...listingQuery,
    enabled: !routeView,
    // Search and filter changes keep the current results until the new ones arrive; switching
    // between Images and Videos never shows the other mode's results.
    placeholderData: (previous, query) => (query?.queryKey[2] === kind ? previous : undefined),
    // A refetch rereads every loaded page in turn. Returning to the tab or the listing, and queue
    // changes, read only the first page (below).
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
  const [incoming, setIncoming] = useState(0);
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
      const viewing = viewerPathId(latest.current.location.pathname);
      if (!viewing && fresh > 0 && top !== undefined && top < 0) {
        first.items = first.items.slice(fresh);
        setIncoming(fresh);
      } else setIncoming(0);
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
  const pendingFirst = useRef<typeof listingKey | null>(null);
  const refreshFirst = useCallback(() => {
    // A date jump can skip thousands of items. Never bridge from the newest page to that window.
    if (historical || routeView) return;
    if (
      client.isFetching({ queryKey: listingKey, exact: true }) ||
      client.isFetching({ queryKey: refreshKey, exact: true })
    ) {
      pendingFirst.current = listingKey;
      return;
    }
    pendingFirst.current = null;
    if (client.getQueryData(listingKey)) {
      if (sort === "newest") void readFirst({ cancelRefetch: false });
      else void client.invalidateQueries({ queryKey: listingKey, exact: true });
    }
  }, [client, historical, listingKey, readFirst, refreshKey, routeView, sort]);
  useEffect(
    () => () => {
      pendingFirst.current = null;
    },
    [listingKey],
  );
  // Cached results show at once, then their first page is read again; a first load reads it once.
  useEffect(() => {
    if (client.getQueryData(listingKey)) refreshFirst();
  }, [listingKey]);
  // A return or final completion during a read still needs a fresh head once that read settles.
  useEffect(() => {
    if (!gallery.isFetching && !refresh.isFetching && pendingFirst.current === listingKey)
      refreshFirst();
  }, [
    gallery.isFetching,
    gallery.dataUpdatedAt,
    gallery.errorUpdatedAt,
    listingKey,
    refresh.isFetching,
    refresh.dataUpdatedAt,
    refresh.errorUpdatedAt,
    refreshFirst,
  ]);
  // Pending tiles need polling for live previews only while the listing can show them. Other
  // sorts would reread every loaded page, so their tiles change only as the queue does.
  useEffect(() => {
    if (routeView || !showWork || !jobs?.active || sort !== "newest") return;
    const timer = setInterval(() => {
      if (!document.hidden) void refreshFirst();
    }, 3000);
    return () => clearInterval(timer);
  }, [routeView, showWork, jobs?.active, refreshFirst, sort]);
  useEffect(
    () =>
      focusManager.subscribe((focused) => {
        if (focused) void refreshFirst();
      }),
    [refreshFirst],
  );
  const seenJobs = useRef(jobs?.key);
  useEffect(() => {
    if (seenJobs.current === jobs?.key) return;
    // The queue's first reply arrives with the listing's own first read, so it changes nothing.
    const arrived = seenJobs.current !== undefined;
    seenJobs.current = jobs?.key;
    if (arrived) void refreshFirst();
  }, [jobs?.key, refreshFirst]);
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
  useEffect(() => setIncoming(0), [listingKey]);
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
  // A retry keeps its original's place, which may lie past the first page: its progress rereads
  // every loaded page.
  const seenRetries = useRef(jobs?.retried);
  useEffect(() => {
    const seen = seenRetries.current;
    seenRetries.current = jobs?.retried;
    if (seen === undefined || seen === jobs?.retried) return;
    void client.invalidateQueries({ queryKey: listingKey, exact: true });
  }, [jobs?.retried, client, listingKey]);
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
  const listingScope = useMemo(() => JSON.stringify(listingKey), [listingKey]);
  const total = gallery.data?.pages.at(-1)?.totalApprox;
  // Reconciled only when the listing or the shown item changes, not on every gallery render.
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
  // The query the shown results answer, and whether they are uploads: placeholder results still
  // answer the previous one, and keep its heading until the new ones arrive.
  const [results, setResults] = useState({ key: listingScope, uploads: filters.uploads });
  if (!gallery.isPlaceholderData && results.key !== listingScope)
    setResults({ key: listingScope, uploads: filters.uploads });
  const resultsKey = results.key;
  const selection = useGallerySelection(loaded, scope, {
    complete: !gallery.hasNextPage && !gallery.hasPreviousPage,
    ready: Boolean(gallery.data) && !gallery.isPlaceholderData && query === search,
    load: async (match, signal) =>
      (await galleryPage(listing, "", signal, { selection: match })).items,
  });
  // Uploads alone already has its own control in the toolbar.
  const toggledOnly =
    !search &&
    !similar &&
    filters.uploads &&
    JSON.stringify({ ...filters, uploads: false }) === JSON.stringify(emptyGalleryFilters);
  const clearFilters = () => {
    setFilters(emptyGalleryFilters);
    removeSimilar();
  };
  // The image ranks first, being most like itself, unless the filters leave it out.
  const similarSource = loaded.find((item) => item.id === similar);
  const tryAgain = useTryAgain(loaded);
  const openItem = useCallback(
    (item: MediaItem) => {
      setFocusItem(null);
      const { chat, collection, collectionFilters, set, show, similar, turn } =
        latest.current.state || {};
      void routerNavigate(viewerPath(item), {
        state: {
          chat,
          collection,
          collectionFilters,
          set,
          show,
          similar,
          turn,
          viewer: true,
        } satisfies PageState,
      });
    },
    [routerNavigate],
  );
  // The composer's output toggle switches the gallery; the route restores that output's draft.
  const switchKind = useCallback(
    (next: MediaKind) => {
      const {
        chat,
        collection,
        collectionFilters,
        compose,
        returnToSource,
        set,
        show,
        similar,
        turn,
      } = latest.current.state || {};
      void routerNavigate(galleryPath(next), {
        replace: Boolean(returnToSource || collection),
        state: {
          chat,
          collection,
          collectionFilters,
          compose,
          returnToSource,
          set,
          show,
          similar,
          turn,
        } satisfies PageState,
      });
    },
    [routerNavigate],
  );
  const showCompared = useCallback(
    (id: string) => routerNavigate(`/compare/${id}`),
    [routerNavigate],
  );
  const source = state?.returnToSource;
  const backToSource = useCallback(() => {
    // A run may finish after the person has already left its composer.
    const current = latest.current;
    if (current.location.key === current.activeRouteKey && current.state?.returnToSource === source)
      void routerNavigate(-1);
  }, [routerNavigate, source]);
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
  const detail = useCallback((item: MediaItem) => mediaProfileName(item, profiles), [profiles]);
  const loraInfo = useQuery(loraInfoQuery).data?.loras;
  const differences = useMemo(
    () => variantDifferences(loaded, profiles, (file) => loraName(file, loraInfo?.[file])),
    [loaded, profiles, loraInfo],
  );
  // Phones without captions hold a tile for its menu instead of showing More.
  const hideMore = phone && !captions;
  const { toggle } = selection;
  const rate = useRate();
  const renderTileActions = useCallback(
    (item: MediaItem, opened: boolean, onOpenedChange: (opened: boolean) => void) => (
      <MediaTileActions
        item={item}
        opened={opened}
        onOpenedChange={onOpenedChange}
        onSelect={() => toggle([item])}
        rate={rate}
        hideMore={hideMore}
        compactItem
      />
    ),
    [hideMore, toggle, rate],
  );
  const openSelectionMenu = useCallback((x: number, y: number) => setMenu({ x, y }), []);
  const tryAgainItem = useCallback(
    (item: MediaItem) => tryAgain([item.jobId || ""]).then(() => undefined),
    [tryAgain],
  );
  const selectionButton = useRef<HTMLButtonElement>(null);
  function doneSelecting() {
    selection.end();
    setMenu(null);
    requestAnimationFrame(() => selectionButton.current?.focus());
  }
  // New uploads show at once under the Uploads filter.
  const upload = useGalleryUpload(() => setFilters((current) => ({ ...current, uploads: true })));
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
  const selectionBar = selection.selecting && (
    <GallerySelectionBar
      selection={{ ...selection, end: doneSelecting }}
      tryAgain={tryAgain}
      menu={menu}
      onMenuClose={() => setMenu(null)}
    />
  );
  const page = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const viewButton = useRef<HTMLButtonElement>(null);
  const viewScroll = useRef<{
    key: string;
    top: number;
    keepFilters?: boolean;
    clearSimilar?: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    const host = page.current;
    const controls = toolbar.current;
    if (!host || !controls) return;
    const measure = () =>
      host.style.setProperty("--gallery-toolbar-height", `${controls.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(controls, { box: "border-box" });
    return () => observer.disconnect();
  }, [routeView]);
  useLayoutEffect(() => {
    if (routeView) {
      if (!isCollectionView(routeView) || !collectionReturn)
        window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }
    const previous = viewScroll.current;
    if (previous?.key !== location.key) return;
    viewScroll.current = null;
    if (!previous.keepFilters) setFilters(emptyGalleryFilters);
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: previous.top, behavior: "instant" });
      viewButton.current?.focus({ preventScroll: true });
      if (previous.clearSimilar) dropState("similar");
    });
    return () => cancelAnimationFrame(frame);
  }, [location.key, routeView, setFilters, dropState]);
  // Images and Videos each keep their own scroll position; a kind not yet shown opens at the top.
  const kindTops = useRef<Partial<Record<MediaKind, number>>>({});
  const shownKind = useRef(kind);
  const kindReturn = useRef<number | null>(null);
  const measureWindow = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (routeView) return;
    const save = () => (kindTops.current[kind] = window.scrollY);
    window.addEventListener("scroll", save, { passive: true });
    return () => window.removeEventListener("scroll", save);
  }, [kind, routeView]);
  useLayoutEffect(() => {
    if (shownKind.current !== kind) {
      shownKind.current = kind;
      kindReturn.current = routeView ? null : (kindTops.current[kind] ?? 0);
      if (!routeView && !listingReady) window.scrollTo({ top: 0, behavior: "instant" });
    }
    if (kindReturn.current === null || !listingReady) return;
    window.scrollTo({ top: kindReturn.current, behavior: "instant" });
    // Show tiles at the restored viewport before the native scroll event arrives.
    measureWindow.current?.();
    kindReturn.current = null;
  }, [kind, routeView, listingReady]);
  const leaveView = (keepFilters = false, clearSimilar = false) => {
    if (viewScroll.current) Object.assign(viewScroll.current, { keepFilters, clearSimilar });
    if (state?.viewFrom) void routerNavigate(-1);
    else {
      if (!keepFilters) setFilters(emptyGalleryFilters);
      void routerNavigate(base, { replace: true });
    }
  };
  const [countsWanted, setCountsWanted] = useState(false);
  const saved = useSavedViews(kind, { search: query, filters, sort }, countsWanted);
  function showView(next: GalleryView) {
    if (next === routeView) return;
    const view = saved.open(next);
    if (view) {
      // A saved view restores its search, filters and sort as the gallery shows them.
      searchAfterTyping.cancel();
      setQueryText(view.search);
      setSearch(view.search);
      setFilters({ ...emptyGalleryFilters, ...view.filters });
      setSort(view.sort);
      if (routeView) leaveView(true, Boolean(similar));
      else if (similar) removeSimilar();
      return;
    }
    if (next === "review" || next === "comparisons" || isCollectionView(next)) {
      // Switching views keeps the gallery entry that Back returns to.
      if (!routeView) viewScroll.current = { key: location.key, top: window.scrollY };
      void routerNavigate(galleryViewPath(kind, next), {
        replace: Boolean(routeView),
        state: routeView
          ? state
          : ({
              chat,
              collection,
              collectionFilters: state?.collectionFilters,
              set: setId,
              show: state?.show,
              similar,
              turn: chatTurn,
              reviewQuery: query,
              viewFrom: location.key,
            } satisfies PageState),
      });
      return;
    }
    const uploads = next === "uploads";
    // Leaving a saved view leaves its search, filters and sort too.
    if (saved.current) {
      setQuery("");
      setFilters({ ...emptyGalleryFilters, uploads });
      setSort("newest");
    } else if (uploads) {
      if (!filters.uploads) setFilters({ ...filters, uploads: true, rating: "" });
    } else {
      setFilters(emptyGalleryFilters);
      if (similar && !routeView) removeSimilar();
    }
    if (routeView) leaveView(uploads);
  }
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
  const view = (
    <ViewMenu<GalleryView>
      label="Gallery View"
      ref={viewButton}
      onOpen={() => setCountsWanted(true)}
      value={
        routeView ??
        (saved.current ? `saved:${saved.current}` : results.uploads ? "uploads" : "gallery")
      }
      groups={[
        [
          { value: "gallery", label: "Gallery", count: counts?.gallery },
          { value: "uploads", label: "Uploads", count: counts?.uploads },
        ],
        [
          { value: "chats", label: "Chats", count: collectionCounts?.chats },
          { value: "comparisons", label: "Comparisons", count: comparisons?.length },
          {
            value: "review",
            label: "Review",
            disabled: selection.selecting,
            count: counts?.review,
          },
          { value: "sets", label: "Sets", count: collectionCounts?.sets },
        ],
        ...(saved.choices.length ? [saved.choices] : []),
      ]}
      actions={routeView ? [] : saved.actions}
      onChange={showView}
    />
  );
  const collectionBack = collection && !chatCollection && (
    <Button
      variant="subtle"
      color="gray"
      size="compact-sm"
      leftSection={<ArrowLeft size={14} />}
      onClick={() => void routerNavigate(-1)}
    >
      Back to Sets
    </Button>
  );
  const chatSets = chat && (
    <ChatSetPicker
      kind={kind}
      chat={chat}
      turn={turn}
      setId={setId}
      onChange={(id) => {
        if ((id || "") === setId) return;
        void routerNavigate(base, {
          replace: true,
          state: { ...latest.current.state, set: id } satisfies PageState,
        });
        window.scrollTo({ top: 0 });
      }}
    />
  );
  // The viewer covers the toolbar, which keeps its last render while the viewer steps.
  const toolbarControls = useHeldWhile(
    <GalleryMediaToolbar
      view={
        chatCollection ? (
          chatSets
        ) : (
          <>
            {phone && collectionBack}
            {view}
          </>
        )
      }
      query={query}
      onQueryChange={setQuery}
      kind={kind}
      value={filters}
      onChange={setFilters}
      sort={sort}
      onSortChange={(next) => {
        setSort(next);
        if (similar) removeSimilar();
        window.scrollTo({ top: 0 });
      }}
      count={gallery.data?.pages.at(-1)?.totalApprox}
      chipTools={!chatCollection && chatSets}
      extraChips={[
        ...(similar
          ? [
              {
                key: "similar",
                label: `${similarChipLabels[strictness]} ${similarSource ? mediaTitle(similarSource) : "Image"}`,
                remove: removeSimilar,
                choice: {
                  label: "Strictness",
                  value: strictness,
                  options: similarStrictnessOptions,
                  onChange: (value: string) => setStrictness(value as SimilarStrictness),
                },
              },
            ]
          : []),
        ...(setId
          ? [
              {
                key: "set",
                label: `Set: ${loaded[0]?.resultSet?.id === setId ? loaded[0].resultSet.title || "Untitled Set" : "Selected Set"}`,
                remove: () => dropState("set"),
              },
            ]
          : []),
        ...(chat && !chatCollection
          ? [
              {
                key: "chat",
                label: turn ? "This Turn" : "This Chat",
                remove: () => {
                  dropState("show");
                  dropState("turn");
                  dropState("chat");
                },
                ...(chatTurn
                  ? {
                      choice: {
                        label: "Chat Results",
                        value: turn ? "turn" : "chat",
                        options: [
                          { value: "turn", label: "This Turn" },
                          { value: "chat", label: "This Chat" },
                        ],
                        onChange: (value: string) =>
                          void routerNavigate(location.pathname, {
                            replace: true,
                            state: {
                              ...location.state,
                              set: undefined,
                              show: value === "chat" ? "chat" : undefined,
                            } satisfies PageState,
                          }),
                      },
                    }
                  : {}),
              },
            ]
          : []),
      ]}
      toggles={
        !chatCollection && <ShowToggles label="Origin" value={filters} onChange={setFilters} />
      }
      actions={
        <>
          {!chatCollection && <GalleryImport upload={upload} />}
          {/* Select stays in place, pressed while selecting; pressing it again ends selection. */}
          <SelectToggle
            chip
            {...(phone ? iconChipProps : chipProps)}
            ref={selectionButton}
            selecting={selection.selecting}
            disabled={!loaded.length && !selection.selecting}
            onClick={selection.selecting ? doneSelecting : selection.start}
          />
        </>
      }
    />,
    Boolean(itemId),
  );
  // While a view's code loads, its toolbar and loading state already sit where the view puts them.
  const loadingView = (label: string) => (
    <Stack gap="sm" className={classes.page}>
      <div className={toolbarClasses.band}>
        <Group gap="xs" mih={44} wrap="nowrap">
          {view}
        </Group>
      </div>
      <LoadingState fill label={label} />
    </Stack>
  );
  if (review) {
    return (
      <Suspense fallback={loadingView("Loading Review")}>
        <GalleryReview
          key={kind}
          listing={{ ...listing, search: query, filters: { ...listing.filters, uploads: false } }}
          leftAt={leftAt}
          view={view}
        />
      </Suspense>
    );
  }
  if (isCollectionView(routeView)) {
    return (
      <GalleryCollections
        kind={kind}
        key={routeView}
        group={routeView}
        query={collectionQueries[routeView]}
        onQueryChange={(text) =>
          setCollectionQueries((current) => ({ ...current, [routeView]: text }))
        }
        filters={browsingFilters[routeView]}
        onFiltersChange={(value) =>
          setBrowsingFilters((current) => ({ ...current, [routeView]: value }))
        }
        view={view}
        returning={collectionReturn}
        onRestore={restoreCollection}
        onOpen={({ id, title }, scope, filters) => {
          setCollectionReturn({ id, top: window.scrollY });
          setQuery("");
          window.scrollTo({ top: 0, behavior: "instant" });
          void routerNavigate(base, {
            state: { ...scope, collection: title, collectionFilters: filters } satisfies PageState,
          });
        }}
      />
    );
  }
  if (routeView === "comparisons") return <ComparisonList view={view} />;
  return (
    <Stack
      ref={page}
      gap="sm"
      className={classes.page}
      onKeyDown={(event) => {
        if (
          !event.defaultPrevented &&
          !(event.target as Element).closest('[role="dialog"]') &&
          (event.metaKey || event.ctrlKey) &&
          event.key.toLowerCase() === "a" &&
          !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
        ) {
          event.preventDefault();
          void selection.selectMatching("all");
        }
      }}
      // Files or folders dropped on the gallery (not on the composer, which takes references) upload.
      onDragOver={(event) => {
        if (event.defaultPrevented || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => {
        if (event.defaultPrevented || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        void droppedFiles(event.dataTransfer).then(upload.upload);
      }}
    >
      {!chatCollection && (
        <VisuallyHidden component="h1">
          {results.uploads ? "Uploads" : kind === "video" ? "Videos" : "Images"}
        </VisuallyHidden>
      )}
      {/* The search and filters stay in place while selecting; the selection bar follows them.
          Phones keep them in sight only while a search, filter or selection applies. */}
      <div
        ref={toolbar}
        className={classes.toolbar}
        data-pinned={
          selection.selecting || Boolean(query || setId || chat) || hasFilters || undefined
        }
      >
        {chatCollection && (
          <Group justify="space-between" gap="xs" wrap="nowrap" mb="xs">
            <Group gap="xs" wrap="nowrap" miw={0}>
              <Button
                component={Link}
                to={galleryViewPath(kind, "chats")}
                replace
                variant="subtle"
                color="gray"
                size="compact-sm"
                aria-label="Back to Chats"
                leftSection={<ArrowLeft size={14} />}
              >
                Chats
              </Button>
              <Title order={1} size="h3" lineClamp={2} title={chatCollection}>
                {chatCollection}
              </Title>
            </Group>
            {chatAddress && (
              <Button component={Link} to={chatAddress} variant="light" size="compact-sm">
                Open Chat
              </Button>
            )}
          </Group>
        )}
        {!phone && collectionBack}
        {toolbarControls}
        {selectionBar}
      </div>
      {itemId &&
        !gallery.isPending &&
        !selected &&
        (link.isError ? (
          <Alert color="red" title="Couldn't Open Result" withCloseButton onClose={closeViewer}>
            {link.error.message}
          </Alert>
        ) : (
          <LoadingState label="Loading Result" />
        ))}
      {gallery.isPending ? (
        <LoadingState fill label="Loading Gallery" />
      ) : gallery.error && !gallery.data ? (
        <Alert color="red" title="Couldn't Load the Gallery">
          <Stack gap="sm" align="flex-start">
            {gallery.error.message}
            <Button
              size="compact-sm"
              variant="default"
              disabled={gallery.isFetching}
              onClick={() => void gallery.refetch()}
            >
              Retry
            </Button>
          </Stack>
        </Alert>
      ) : loaded.length ? (
        <div className={classes.results} data-stale={gallery.isPlaceholderData || undefined}>
          {(arrivals || (!historical && incoming > 0)) && (
            <div className={classes.incoming}>
              <Button
                variant="default"
                size="compact-sm"
                radius="xl"
                leftSection={<ArrowUp size={14} />}
                onClick={() => {
                  if (arrivals) {
                    acknowledge();
                    setJump(undefined);
                    setSort("newest");
                  }
                  window.scrollTo({ top: 0 });
                  if (sort === "newest" && !historical) refreshFirst();
                }}
              >
                {arrivals ? "Jump to New Results" : "New Results"}
              </Button>
            </div>
          )}
          {date && (
            <MorePages
              direction="previous"
              listing={gallery}
              results={resultsKey}
              paused={!!itemId || !!review || gallery.isPlaceholderData}
            />
          )}
          <MediaGrid
            items={loaded}
            comparisonMembers={comparisonMembers}
            results={resultsKey}
            measureWindow={measureWindow}
            byDay={byDay}
            timeline={timeline.data?.days}
            onDate={jumpToDate}
            jumpDay={jumpDate?.day}
            seekPending={gallery.isPlaceholderData}
            leadingPage={gallery.data?.pages[0]?.previousCursor}
            focusItem={focusItem}
            open={openItem}
            selection={selection}
            caption={phone ? (captions ? "pinned" : "none") : "hover"}
            detail={detail}
            differences={differences}
            onSelectionMenu={openSelectionMenu}
            onTryAgain={tryAgainItem}
            renderActions={renderTileActions}
          />
        </div>
      ) : (
        <EmptyState
          fill
          action={
            hasFilters &&
            !toggledOnly && (
              <Button variant="default" onClick={clearFilters}>
                Clear Filters
              </Button>
            )
          }
        >
          {similar
            ? "No similar images yet."
            : toggledOnly
              ? "No uploads."
              : search || hasFilters
                ? "No matches."
                : kind === "video"
                  ? "No videos."
                  : "No images."}
        </EmptyState>
      )}
      <MorePages listing={gallery} results={listingScope} paused={!!itemId || !!review} />
      {!selection.selecting && (
        <ComposerDock
          compose={!!state?.compose}
          shared={state?.shared || ""}
          opening={opening}
          onBack={source ? backToSource : undefined}
          onDropState={dropState}
          onKindChange={switchKind}
          onCompared={showCompared}
        />
      )}
      {saved.dialogs}
      {viewerItem && (
        <MediaViewer
          quiet
          routeBacked
          item={viewerItem}
          itemLoading={needsFullItem && full.isPending}
          items={viewerItems}
          related={loaded}
          total={order?.total}
          navigate={showItem}
          pageRetry={{
            loading: isFetching,
            ...(hasPreviousPage &&
              isFetchPreviousPageError && {
                previous: () => void fetchPreviousPage({ cancelRefetch: false }),
              }),
            ...(hasNextPage &&
              isFetchNextPageError && {
                next: () => void fetchNextPage({ cancelRefetch: false }),
              }),
          }}
          follow={openItem}
          onReturnFocus={(item) => {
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
          }}
          close={closeViewer}
        />
      )}
    </Stack>
  );
}
