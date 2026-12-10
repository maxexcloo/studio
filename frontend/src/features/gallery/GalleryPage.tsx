import { Suspense, useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { type Location, Navigate, useLocation, useNavigate } from "react-router";
import type { StoreMedia } from "studio-web/types";

import { lazyLoaded } from "../../ui/lazyLoaded";
import { failure } from "../../ui/notify";
import { OpenMediaProvider } from "../../ui/SharedMedia";
import { useHeldWhile } from "../../ui/useHeldWhile";
import type { OpenComposerState } from "../generation/openComposer";
import { GalleryList } from "./GalleryList";
import { type Kind, type ShownChoice, type Transient, homeChoice } from "./galleryState";
import { preloadOpening } from "./GalleryTile";
import { TransitionViewer } from "./lazyMedia";
import { useGalleryChoice } from "./useGalleryChoice";
import { type ListRoute, useGalleryListing } from "./useGalleryListing";
import { type GalleryView, useGalleryViews } from "./useGalleryViews";
import { useListReturn } from "./useListReturn";
import { useViewedItem } from "./useViewedItem";
import {
  type GalleryRouteView,
  galleryPath,
  galleryRouteView,
  galleryViewPath,
  viewerPath,
  viewerPathId,
} from "./viewerLink";

// The composer loads beside the page rather than in its first chunk; it starts loading at once.
const [ComposerDock, preloadComposerDock] = lazyLoaded(() =>
  import("../generation/composer/ComposerDock").then((module) => module.ComposerDock),
);
void preloadComposerDock();
const [GalleryRuns] = lazyLoaded(() =>
  import("./GalleryRuns").then((module) => module.GalleryRuns),
);
const [ComparisonList] = lazyLoaded(() =>
  import("../compare/ComparisonList").then((module) => module.ComparisonList),
);

type PageState = Transient &
  OpenComposerState & {
    compose?: boolean;
    shareFailed?: boolean;
    shared?: string;
    /** The item opened from the gallery, so closing it goes Back. */
    viewer?: boolean;
  };

/**
 * Links already shared carried the gallery's state as query parameters; they move into history
 * state. The installed app's share target arrives as `?compose=1&shared=<id>`.
 */
function cleanLocation({ pathname, search, state }: Location) {
  const params = new URLSearchParams(search);
  // Browsers opened over the gallery keep their pages.
  const kept = new URLSearchParams(
    [...params].filter(([name]) => name === "civitai" || name === "reddit"),
  );
  const next: PageState = { ...(state as PageState | null) };
  for (const name of ["q", "set", "shared", "similar"] as const) {
    const value = params.get(name);
    if (value) next[name] = value;
  }
  if (params.get("compose") === "1") next.compose = true;
  if (params.get("shareFailed") === "1") next.shareFailed = true;
  return { pathname, search: kept.size ? `?${kept}` : "", state: next };
}

/** Acts once on a cue the route state carries, such as `home` or `q`. */
function useCue<T>(cue: T | undefined, act: (cue: T) => void) {
  const run = useEffectEvent(act);
  useEffect(() => {
    if (cue !== undefined && cue !== false) run(cue);
  }, [cue]);
}

export function GalleryPage({ activeRouteKey }: { activeRouteKey: string }) {
  const location = useLocation();
  const route = galleryRouteView(location.pathname);
  if (route === "chats") return <Navigate to={location.pathname.replace(/\/chats$/, "")} replace />;
  // Comparisons keeps its search and filters in the URL.
  if (location.search && route !== "comparisons") {
    const clean = cleanLocation(location);
    if (clean.search !== location.search)
      return <Navigate to={clean} state={clean.state} replace />;
  }
  return <Gallery activeRouteKey={activeRouteKey} />;
}

function Gallery({ activeRouteKey }: { activeRouteKey: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const state = (location.state ?? {}) as PageState;
  const route = galleryRouteView(location.pathname);
  const listRoute: ListRoute = route === "review" ? route : undefined;
  const gallery = useGalleryChoice();
  const { choice, setTransient } = gallery;
  const kind = choice.kind;
  const itemId = Number(viewerPathId(location.pathname)) || 0;
  const listing = useGalleryListing(choice, listRoute, route !== "runs" && route !== "comparisons");
  const latest = useRef({ location, activeRouteKey });
  latest.current = { location, activeRouteKey };
  const viewButton = useRef<HTMLButtonElement>(null);
  const [chipLabels, setChipLabels] = useState<string[]>([]);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const place = useListReturn(route, kind, viewButton);
  /** Shows a view: route views push an entry Back leaves, which returns to the list's place. */
  const showView = (view: GalleryView, saved?: ShownChoice) => {
    const keep = (change: Partial<PageState>, base = galleryPath(kind)) =>
      void navigate(base, {
        replace: Boolean(route),
        state: {
          ...(route ? {} : state),
          similar: undefined,
          set: undefined,
          thread: undefined,
          until: undefined,
          ...change,
        },
      });
    if (place.back(view)) return;
    if (saved) {
      gallery.show(saved);
      return keep(
        { collection: undefined },
        saved.uploads ? galleryViewPath(kind, "uploads") : undefined,
      );
    }
    if (view.startsWith("collection:")) return keep({ collection: view.slice(11) });
    if (view === "gallery" || view === "uploads") gallery.show(homeChoice(choice.sort));
    if (view === "gallery") return keep({ collection: undefined });
    place.leave(views.value);
    void navigate(galleryViewPath(kind, view as GalleryRouteView), { replace: Boolean(route) });
  };
  const views = useGalleryViews({
    choice,
    listing,
    route,
    chipLabels,
    selecting,
    onChange: showView,
    ref: viewButton,
  });
  useEffect(() => {
    const idle = window.requestIdleCallback ?? setTimeout;
    const cancel = window.cancelIdleCallback ?? clearTimeout;
    const handle = idle(preloadOpening);
    return () => cancel(handle);
  }, []);
  useCue(state.home, () => {
    gallery.show(homeChoice(choice.sort));
    setTransient({ home: undefined });
  });
  // Similar ranks from the top.
  useEffect(() => {
    if (state.similar) window.scrollTo({ top: 0 });
  }, [state.similar]);
  // A caption tag in Details links here with `q`: it becomes the search.
  useCue(state.q, (q) => {
    gallery.setQuery(q);
    setTransient({ q: undefined });
  });
  useCue(state.shareFailed, () => {
    failure("Studio couldn't add the shared file.");
    setTransient({ shareFailed: undefined } as Partial<Transient>);
  });
  // `useOpenComposer` asks once; `compose` keeps the composer open through a reload.
  const [opening, setOpening] = useState("");
  useCue(state.openComposer, () => {
    setOpening(location.key);
    setTransient({ openComposer: undefined } as Partial<Transient>);
  });
  const source = state.returnToSource;
  const backToSource = useCallback(() => {
    // A run may finish after the person has already left its composer.
    const current = latest.current;
    if (
      current.location.key === current.activeRouteKey &&
      (current.location.state as PageState | null)?.returnToSource === source
    )
      void navigate(-1);
  }, [navigate, source]);
  const switchKind = useCallback(
    (next: Kind) => {
      const { compose, returnToSource, set, similar } = (latest.current.location.state ??
        {}) as PageState;
      void navigate(galleryPath(next), {
        replace: Boolean(returnToSource),
        state: { compose, returnToSource, set, similar },
      });
    },
    [navigate],
  );
  const { opened, viewed } = useViewedItem(itemId, listing);
  const openItem = useCallback(
    (item: StoreMedia) => {
      setFocusKey(null);
      const { pathname, state } = latest.current.location;
      const list = galleryRouteView(pathname) ?? (state as PageState | null)?.list;
      void navigate(viewerPath({ id: String(item.id), type: item.kind as Kind }), {
        state: { ...(state as object), list, viewer: true },
      });
    },
    [navigate],
  );
  const showItem = useCallback(
    (item: StoreMedia) =>
      void navigate(viewerPath({ id: String(item.id), type: item.kind as Kind }), {
        replace: true,
        state: latest.current.location.state,
      }),
    [navigate],
  );
  const closeViewer = useCallback(() => {
    const current = latest.current;
    if (current.activeRouteKey !== current.location.key) return;
    const state = current.location.state as PageState | null;
    const list = state?.list ? galleryViewPath(kind, state.list) : galleryPath(kind);
    if (state?.viewer) void navigate(-1);
    else void navigate(list, { replace: true, state });
  }, [navigate, kind]);
  const dock = !selecting && (!route || route === "trash" || route === "uploads") && (
    <Suspense fallback={null}>
      <ComposerDock
        kind={kind}
        compose={Boolean(state.compose)}
        shared={state.shared ?? ""}
        opening={opening}
        onBack={source ? backToSource : undefined}
        onDropState={(name) => setTransient({ [name]: undefined } as Partial<Transient>)}
        onKindChange={switchKind}
        onCompared={(id) => void navigate(`/compare/${id}`)}
      />
    </Suspense>
  );
  // Covered by the viewer, the list, grid and composer keep their last render while it steps.
  const page = useHeldWhile(
    route === "runs" ? (
      <Suspense fallback={null}>
        <GalleryRuns
          kind={kind}
          view={views.menu}
          onOpen={(set) =>
            void navigate(galleryPath(kind), { state: { set: String(set.id) } satisfies PageState })
          }
        />
      </Suspense>
    ) : route === "comparisons" ? (
      <Suspense fallback={null}>
        <ComparisonList view={views.menu} />
      </Suspense>
    ) : (
      <GalleryList
        gallery={gallery}
        listing={listing}
        route={listRoute}
        view={views.menu}
        viewButton={viewButton}
        viewer={Boolean(itemId)}
        focusKey={focusKey}
        onChips={setChipLabels}
        onSelecting={setSelecting}
        onOpen={openItem}
        dock={dock}
      />
    ),
    Boolean(itemId && opened),
  );
  return (
    <OpenMediaProvider value={viewed ? String(viewed.id) : null}>
      {page}
      {views.dialogs}
      {viewed && (
        <TransitionViewer
          quiet
          item={viewed}
          items={listing.items}
          total={listing.timeline.total ?? undefined}
          navigate={showItem}
          follow={openItem}
          onReturnFocus={(item: StoreMedia) => setFocusKey(`m${item.id}`)}
          close={closeViewer}
        />
      )}
    </OpenMediaProvider>
  );
}
