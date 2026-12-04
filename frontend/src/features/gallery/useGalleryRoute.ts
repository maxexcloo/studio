import { useDebouncedCallback } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import {
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type Location,
  type NavigateFunction,
  type NavigateOptions,
  type To,
  useLocation,
  useNavigate,
} from "react-router";

import type { GalleryFilterValues } from "../../../../shared/gallery-filters";
import type { GallerySort } from "../../../../shared/gallery-sort";
import type { MediaItem, MediaKind } from "../../../../shared/media";
import { failure } from "../../api";
import { useAccount } from "../auth/AccountGate";
import { useRemembered } from "../auth/useRemembered";
import { chatConversationPath } from "../chat/links";
import { useGenerationActions } from "../generation/GenerationProvider";
import type { OpenComposerState } from "../generation/openComposer";
import { preferencesQuery } from "../settings/accountPreferences";
import type { CollectionReturn } from "./GalleryCollections";
import { emptyGalleryFilters } from "./GalleryFilters";
import type { CollectionGroup } from "./queries";
import { useSavedViews } from "./SavedViews";
import { useSimilarStrictness } from "./similarStrictness";
import { useGalleryDeparture } from "./useGalleryDeparture";
import {
  type GalleryRouteView,
  type GalleryState,
  galleryKind,
  galleryPath,
  galleryRouteView,
  galleryViewPath,
  isCollectionView,
  viewerPath,
  viewerPathId,
} from "./viewerLink";

export type PageState = GalleryState &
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
export type GalleryView = "gallery" | "uploads" | GalleryRouteView | `saved:${string}`;

/**
 * Links already shared (in chats too) carried the viewer's item and the gallery's state as query
 * parameters, and Videos once lived at /video; they move to the item's path and history state.
 * The installed app's share target still arrives as `?compose=1&shared=<id>`.
 */
export function cleanGalleryLocation(location: Location) {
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

export function useGalleryRoute(activeRouteKey: string) {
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
  const [focusItem, setFocusItem] = useState<string | null>(null);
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
  const viewButton = useRef<HTMLButtonElement>(null);
  const viewScroll = useRef<{
    key: string;
    top: number;
    keepFilters?: boolean;
    clearSimilar?: boolean;
  } | null>(null);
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

  return {
    location,
    state,
    routeView,
    review,
    collection,
    collectionQueries,
    setCollectionQueries,
    browsingFilters,
    setBrowsingFilters,
    collectionReturn,
    setCollectionReturn,
    restoreCollection,
    query,
    search,
    setQuery,
    routerNavigate,
    kind,
    leftAt,
    acknowledged,
    acknowledge,
    base,
    profiles,
    captions,
    filters,
    setFilters,
    sort,
    setSort,
    itemId,
    setId,
    chat,
    chatCollection,
    chatAddress,
    chatTurn,
    turn,
    showWork,
    similar,
    strictness,
    setStrictness,
    dropState,
    removeSimilar,
    opening,
    focusItem,
    setFocusItem,
    openItem,
    switchKind,
    showCompared,
    source,
    backToSource,
    latest,
    viewButton,
    countsWanted,
    setCountsWanted,
    saved,
    showView,
  };
}
