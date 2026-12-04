import { Alert, Button, Group, Stack, Title, VisuallyHidden } from "@mantine/core";
import { ArrowLeft, ArrowUp } from "lucide-react";
import { Suspense, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { Link, Navigate, useLocation } from "react-router";

import type { MediaItem, MediaKind } from "../../../../shared/media";
import { EmptyState } from "../../ui/EmptyState";
import { lazyLoaded } from "../../ui/lazyLoaded";
import { LoadingState } from "../../ui/LoadingState";
import { usePhone } from "../../ui/usePhone";
import { ComparisonList } from "../compare/ComparisonList";
import { ComposerDock } from "../generation/ComposerDock";
import { GalleryCollections } from "./GalleryCollections";
import { galleryViewMenu, useGalleryControls } from "./GalleryControls";
import { emptyGalleryFilters } from "./GalleryFilters";
import { droppedFiles, useGalleryUpload } from "./GalleryImport";
import { MediaViewer } from "./lazyMedia";
import { MediaGrid } from "./MediaGrid";
import { mediaProfileName } from "./mediaLabels";
import { MorePages } from "./MorePages";
import { useGalleryListing } from "./useGalleryListing";
import { type PageState, cleanGalleryLocation, useGalleryRoute } from "./useGalleryRoute";
import { useGallerySelectionController } from "./useGallerySelectionController";
import { useGalleryViewer } from "./useGalleryViewer";
import { galleryRouteView, galleryViewPath, isCollectionView } from "./viewerLink";

import toolbarClasses from "../../ui/PageToolbar.module.css";
import classes from "./GalleryPage.module.css";

const [GalleryReview] = lazyLoaded(() =>
  import("./GalleryReview").then((module) => module.GalleryReview),
);

export function GalleryPage({ activeRouteKey }: { activeRouteKey: string }) {
  const location = useLocation();
  const comparisons = galleryRouteView(location.pathname) === "comparisons";
  if ((location.search && !comparisons) || location.pathname === "/video") {
    const { pathname, search, state } = cleanGalleryLocation(location);
    if (pathname !== location.pathname || search !== location.search)
      return <Navigate to={{ pathname, search }} state={state} replace />;
  }
  return <Gallery activeRouteKey={activeRouteKey} />;
}

function Gallery({ activeRouteKey }: { activeRouteKey: string }) {
  const route = useGalleryRoute(activeRouteKey);
  const {
    acknowledge,
    backToSource,
    base,
    browsingFilters,
    captions,
    chat,
    chatAddress,
    chatCollection,
    collectionReturn,
    collectionQueries,
    dropState,
    filters,
    focusItem,
    itemId,
    kind,
    leftAt,
    openItem,
    opening,
    profiles,
    query,
    removeSimilar,
    restoreCollection,
    review,
    routeView,
    routerNavigate,
    saved,
    search,
    setBrowsingFilters,
    setCollectionQueries,
    setCollectionReturn,
    setFilters,
    setId,
    setQuery,
    setSort,
    showCompared,
    similar,
    sort,
    source,
    state,
    switchKind,
  } = route;
  const listingState = useGalleryListing(route);
  const {
    arrivals,
    byDay,
    comparisonMembers,
    date,
    gallery,
    hasFilters,
    historical,
    incoming,
    jumpDate,
    jumpToDate,
    listing,
    listingReady,
    listingScope,
    loaded,
    refreshFirst,
    results,
    resultsKey,
    setJump,
    timeline,
  } = listingState;
  const {
    closeViewer,
    itemLoading,
    link,
    pageRetry,
    returnFocus,
    selected,
    showItem,
    total,
    viewerItem,
    viewerItems,
  } = useGalleryViewer(route, listingState);
  const phone = usePhone();
  const selectionControls = useGallerySelectionController(route, listingState, phone);
  const {
    onSelectionKey,
    openSelectionMenu,
    renderTileActions,
    selection,
    selectionBar,
    tryAgainItem,
  } = selectionControls;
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
  const detail = useCallback((item: MediaItem) => mediaProfileName(item, profiles), [profiles]);
  const upload = useGalleryUpload(() => setFilters((current) => ({ ...current, uploads: true })));
  const page = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const selectionLayer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = page.current;
    const controls = toolbar.current;
    if (!host || !controls) return;
    const layer = selectionLayer.current;
    const measure = () =>
      host.style.setProperty(
        "--gallery-toolbar-height",
        `${controls.offsetHeight + (layer?.offsetHeight ?? 0)}px`,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(controls, { box: "border-box" });
    if (layer) observer.observe(layer, { box: "border-box" });
    return () => observer.disconnect();
  }, [routeView, selection.selecting]);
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

  const view = galleryViewMenu(route, listingState, selection.selecting);
  const { collectionBack, toolbarControls } = useGalleryControls(
    route,
    listingState,
    selectionControls,
    upload,
    phone,
    view,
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
      onKeyDown={onSelectionKey}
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
        {selectionBar && (
          <div ref={selectionLayer} className={classes.selectionLayer}>
            {selectionBar}
          </div>
        )}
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
          itemLoading={itemLoading}
          items={viewerItems}
          related={loaded}
          total={total}
          navigate={showItem}
          pageRetry={pageRetry}
          follow={openItem}
          onReturnFocus={returnFocus}
          close={closeViewer}
        />
      )}
    </Stack>
  );
}
