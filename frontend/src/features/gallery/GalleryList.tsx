import { Alert, Button, Stack, VisuallyHidden } from "@mantine/core";
import { ArrowUp } from "lucide-react";
import {
  type ReactNode,
  Suspense,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { StoreMedia } from "studio-web/types";

import { EmptyState } from "../../ui/EmptyState";
import { lazyLoaded } from "../../ui/lazyLoaded";
import { LoadingState } from "../../ui/LoadingState";
import { plural } from "../../ui/plural";
import { SelectToggle } from "../../ui/SelectToggle";
import { usePhone } from "../../ui/usePhone";
import { chipProps, iconChipProps } from "../generation/chip";
import { useDifferences } from "./differences";
import { FilterPanel } from "./FilterPanel";
import { GalleryImport, droppedFiles, useGalleryUpload } from "./GalleryImport";
import { GalleryReview } from "./GalleryReview";
import { narrows } from "./galleryState";
import { GalleryMediaToolbar } from "./GalleryToolbar";
import { dayOf, endOfDay } from "./itemLabels";
import { MediaGrid } from "./MediaGrid";
import { MorePages } from "./MorePages";
import { useGalleryChips } from "./useGalleryChips";
import type { GalleryChoiceState } from "./useGalleryChoice";
import type { GalleryListing, ListRoute } from "./useGalleryListing";
import { useGallerySelection } from "./useGallerySelection";
import { useNewResults } from "./useNewResults";
import { useTileRenderer } from "./useTileRenderer";

import classes from "./GalleryPage.module.css";

const [GallerySelectionBar] = lazyLoaded(() =>
  import("./GallerySelectionBar").then((module) => module.GallerySelectionBar),
);

/** The gallery's list: toolbar, selection bar, the grid by day, and its empty and failed states. */
export function GalleryList({
  gallery,
  listing,
  route,
  view,
  viewer,
  focusKey,
  onChips,
  onSelecting,
  onOpen,
  dock,
}: {
  gallery: GalleryChoiceState;
  listing: GalleryListing;
  route: ListRoute;
  view: ReactNode;
  viewButton: RefObject<HTMLButtonElement | null>;
  /** The viewer is open: the list holds still and loads no more. */
  viewer: boolean;
  focusKey: string | null;
  onChips: (labels: string[]) => void;
  onSelecting: (selecting: boolean) => void;
  onOpen: (item: StoreMedia) => void;
  dock: ReactNode;
}) {
  const phone = usePhone();
  const { choice } = gallery;
  const { transient } = choice;
  const { entries, list, timeline } = listing;
  const { older, newer } = list;
  const stale = older.isPlaceholderData || Boolean(newer?.isPlaceholderData);
  const shown = useDifferences(entries);
  const selection = useGallerySelection(entries, listing.scope, listing.loadAll);
  useEffect(() => onSelecting(selection.selecting), [selection.selecting, onSelecting]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const tiles = useTileRenderer({
    entries,
    selection,
    onOpen,
    onSelectionMenu: (x, y) => setMenu({ x, y }),
  });
  const facetsWanted = useState(false);
  const chips = useGalleryChips(gallery, listing, facetsWanted[0]);
  const labels = chips.labels.join("\n");
  useEffect(() => onChips(labels ? labels.split("\n") : []), [labels, onChips]);
  const upload = useGalleryUpload(() => {
    gallery.setUploads(true);
    gallery.setTransient({ collection: undefined, trash: undefined });
  });
  const selectButton = useRef<HTMLButtonElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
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
  }, []);
  const doneSelecting = () => {
    selection.end();
    setMenu(null);
    requestAnimationFrame(() => selectButton.current?.focus());
  };
  const narrowed = narrows(choice);
  const count =
    typeof timeline.total !== "number"
      ? undefined
      : route === "review"
        ? `${timeline.total.toLocaleString()} Left`
        : plural(timeline.total, choice.kind === "video" ? "Video" : "Image");
  const title = route
    ? "Review"
    : transient.trash
      ? "Trash"
      : choice.uploads
        ? "Uploads"
        : choice.kind === "video"
          ? "Videos"
          : "Images";
  const empty = transient.similar
    ? "No similar items yet."
    : choice.query || narrowed
      ? "No matches."
      : transient.trash
        ? "Trash is empty."
        : `No ${title.toLowerCase()}.`;
  const arrived = useNewResults(entries, listing.scope);
  const jumpTo = (day: { day: string }) => gallery.setTransient({ until: endOfDay(day.day) });
  return (
    <Stack
      ref={page}
      gap="sm"
      className={classes.page}
      onKeyDown={(event) => {
        const target = event.target as HTMLElement;
        if (
          !event.defaultPrevented &&
          (event.metaKey || event.ctrlKey) &&
          event.key.toLowerCase() === "a" &&
          !target.closest('[role="dialog"], input, textarea, [contenteditable]')
        ) {
          event.preventDefault();
          selection.start();
          void selection.quick("all");
        }
      }}
      // Files or folders dropped on the gallery (not the composer, which takes references) upload.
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
      <VisuallyHidden component="h1">{title}</VisuallyHidden>
      {/* The search and filters stay in place while selecting; the selection bar follows them.
          Phones keep them in sight only while a search, filter or selection applies. */}
      <div
        ref={toolbar}
        className={classes.toolbar}
        data-pinned={selection.selecting || Boolean(gallery.query) || narrowed || undefined}
      >
        <GalleryMediaToolbar
          view={view}
          query={gallery.query}
          onQueryChange={gallery.setQuery}
          sort={transient.similar ? undefined : choice.sort}
          onSortChange={(sort) => {
            gallery.setSort(sort);
            gallery.setTransient({ similar: undefined, until: undefined });
            window.scrollTo({ top: 0 });
          }}
          chips={chips.chips}
          onClear={chips.clear}
          count={count}
          panel={
            <FacetsOpen onOpen={facetsWanted[1]}>
              <FilterPanel
                value={choice.filters}
                onChange={gallery.setFilters}
                facetCounts={chips.facets}
                compare={chips.compare}
              />
            </FacetsOpen>
          }
          review={route === "review"}
          actions={
            <>
              {!transient.trash && <GalleryImport upload={upload} />}
              <SelectToggle
                chip
                {...(phone ? iconChipProps : chipProps)}
                ref={selectButton}
                selecting={selection.selecting}
                disabled={!entries.length && !selection.selecting}
                onClick={selection.selecting ? doneSelecting : selection.start}
              />
            </>
          }
        />
        {selection.selecting && (
          <Suspense fallback={null}>
            <GallerySelectionBar
              selection={{ ...selection, end: doneSelecting }}
              trash={Boolean(transient.trash)}
              menu={menu}
              onMenuClose={() => setMenu(null)}
            />
          </Suspense>
        )}
      </div>
      {older.isPending ? (
        <LoadingState fill label="Loading Gallery" />
      ) : older.isError && !older.data ? (
        <Alert color="red" title="Couldn't Load the Gallery">
          <Stack gap="sm" align="flex-start">
            {older.error.message}
            <Button
              size="compact-sm"
              variant="default"
              disabled={older.isFetching}
              onClick={() => void older.refetch()}
            >
              Retry
            </Button>
          </Stack>
        </Alert>
      ) : route === "review" ? (
        <GalleryReview listing={listing} narrowed={Boolean(choice.query) || narrowed} />
      ) : entries.length ? (
        <div className={classes.results} data-stale={stale || undefined}>
          {arrived && (
            <div className={classes.incoming}>
              <Button
                variant="default"
                size="compact-sm"
                radius="xl"
                leftSection={<ArrowUp size={14} />}
                onClick={() => window.scrollTo({ top: 0 })}
              >
                New Results
              </Button>
            </div>
          )}
          {newer && (
            <MorePages above listing={newer} results={listing.scope} paused={viewer || stale} />
          )}
          <MediaGrid
            entries={shown}
            results={listing.scope}
            leading={newer ? entries[0]?.key : undefined}
            focusKey={focusKey}
            timeline={listing.byDay ? timeline.days : undefined}
            onDate={jumpTo}
            jumpDay={transient.until ? dayOf(transient.until - 1) : undefined}
            seekPending={stale}
            renderTile={tiles.render}
            handlers={tiles.handlers}
          />
        </div>
      ) : (
        <EmptyState
          fill
          action={
            narrowed && (
              <Button variant="default" onClick={chips.clear}>
                Clear Filters
              </Button>
            )
          }
        >
          {empty}
        </EmptyState>
      )}
      <MorePages listing={older} results={listing.scope} paused={viewer || stale} />
      {dock}
    </Stack>
  );
}

/** Reads the facet counts while the Filter popup shows its panel. */
function FacetsOpen({
  onOpen,
  children,
}: {
  onOpen: (open: boolean) => void;
  children: ReactNode;
}) {
  useEffect(() => onOpen(true), [onOpen]);
  useEffect(() => () => onOpen(false), [onOpen]);
  return children;
}
