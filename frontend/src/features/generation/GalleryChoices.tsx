import { Alert, ScrollArea } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import {
  type ReactNode,
  type RefObject,
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { GalleryFilterValues } from "../../../../shared/gallery-filters";
import { type GallerySort, gallerySortGroups } from "../../../../shared/gallery-sort";
import type { MediaItem } from "../../../../shared/media";
import { EmptyState } from "../../ui/EmptyState";
import { LoadingState } from "../../ui/LoadingState";
import { SortMenu } from "../../ui/SortMenu";
import {
  GalleryFilterPanel,
  ShowToggles,
  emptyGalleryFilters,
  useActiveFilters,
} from "../gallery/GalleryFilters";
import { useGridRows } from "../gallery/MediaGrid";
import { mediaTitle, videoDuration } from "../gallery/mediaLabels";
import { useMediaPreview } from "../gallery/MediaPreview";
import { MorePages } from "../gallery/MorePages";
import { versionGroups } from "../gallery/versions";
import { VideoDurationBadge } from "../gallery/VideoDurationBadge";
import { PickerGrid, PickerHeader, PickerTile } from "./Picker";
import { queueQuery } from "./Queue";
import { galleryReferenceType, useGalleryMedia } from "./references";
import type { ReferenceBrowser } from "./useReferenceBrowser";

type Tab = ReferenceBrowser["state"]["tab"];

type TileChoice = (
  item: MediaItem,
  name: string,
) => { label: string; selected: boolean; disabled: boolean; onToggle: () => void };

const name = (item: MediaItem, index: number) =>
  item.uploaded ? `Upload ${index + 1}` : mediaTitle(item);

/** The gallery's images, all or uploaded. */
export const galleryTabs: { value: Tab; label: string }[] = [
  { value: "gallery", label: "Gallery" },
  { value: "uploads", label: "Uploads" },
];

/**
 * The gallery's images to choose from, as the References sheet and the card editors show them: the
 * picker header, any notice under it, and paged, virtualised tiles that keep their scroll place
 * in `browser`. `onLayer` hears while a preview is open.
 * Render inside a flex column that bounds its height.
 */
export function GalleryChoices({
  label,
  kind = "image",
  uploadTile,
  browser,
  enabled,
  sorting,
  notice,
  tile,
  onLayer,
}: {
  /** Names the picker and its grid, such as "References". */
  label: string;
  kind?: "image" | "video";
  uploadTile?: ReactNode;
  browser: ReferenceBrowser;
  enabled: boolean;
  sorting?: { value: GallerySort; onChange: (value: GallerySort) => void };
  notice?: ReactNode;
  /** Each image's tile: its accessible label, from `name`, whether it is chosen and what a tap does. */
  tile: TileChoice;
  onLayer?: (open: boolean) => void;
}) {
  const { filters, originalsOnly } = browser.state;
  const tab = galleryTabs.some((item) => item.value === browser.state.tab)
    ? browser.state.tab
    : "gallery";
  const searched = galleryTabs.find((item) => item.value === tab)?.label;
  const uploads = tab === "uploads";
  function browse(patch: Partial<ReferenceBrowser["state"]>) {
    browser.scroll.current = 0;
    browser.setState((previous) => ({ ...previous, ...patch }));
  }
  // Uploads is the gallery's own filter, set by the tab; uploads have no ratings or versions, so
  // the Show filters stay out of it.
  const applied = uploads ? { ...filters, rating: "" as const, uploads } : filters;
  const grouped = !uploads && originalsOnly;
  const filterProps = {
    kind,
    value: filters,
    onChange: (filters: GalleryFilterValues) => browse({ filters }),
  };
  // Filter ▾ counts what the tab applies.
  const activeFilters = useActiveFilters({ ...filterProps, value: applied }, [
    ...(grouped
      ? [
          {
            key: "versions",
            label: "Originals Only",
            remove: () => browse({ originalsOnly: false }),
          },
        ]
      : []),
  ]);
  // Typing renders only the choices; the editor that keeps the browsing takes the query once it
  // settles.
  const [query, setQuery] = useState(browser.state.query);
  const [search] = useDebouncedValue(query, 250);
  const { setState, scroll } = browser;
  const kept = browser.state.query;
  useEffect(() => {
    if (search === kept) return;
    scroll.current = 0;
    setState((previous) => ({ ...previous, query: search }));
  }, [search, kept, scroll, setState]);
  const { listing, items: loaded } = useGalleryMedia(
    search,
    applied,
    enabled,
    sorting?.value,
    kind,
  );
  const queue = useQuery({ ...queueQuery, enabled: grouped }).data?.jobs;
  const items = grouped ? versionGroups(loaded, queue || []).map((group) => group[0]) : loaded;
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const leadingTile = uploads && uploadTile;
  const leadingCount = leadingTile ? 1 : 0;
  // Tiles are square, so every row has one height.
  const { columns, pitch, first, last, style } = useGridRows(
    grid,
    items.length + leadingCount,
    viewport,
  );
  const start = Math.max(0, first * columns - leadingCount);
  const shown = items.slice(start, Math.max(0, last * columns - leadingCount));
  const restoreScroll = useRef(true);
  useLayoutEffect(() => {
    if (!viewport) restoreScroll.current = true;
    else if (restoreScroll.current && items.length && pitch) {
      viewport.scrollTop = browser.scroll.current;
      restoreScroll.current = false;
    }
  }, [viewport, items.length, pitch, browser.scroll]);
  const preview = useMediaPreview();
  useEffect(() => onLayer?.(preview.opened), [preview.opened, onLayer]);
  // Tiles act through the latest choices, so a scroll renders only the tiles entering the window.
  const latest = useRef({ tile, items, preview });
  latest.current = { tile, items, preview };
  const morePages = (
    <MorePages
      listing={listing}
      results={JSON.stringify([search, filters, tab, sorting?.value])}
      root={items.length ? viewport : null}
    />
  );
  return (
    <>
      <PickerHeader
        label={label}
        tabs={[galleryTabs]}
        tab={tab}
        onTabChange={(tab) => browse({ tab })}
        searched={searched}
        query={query}
        onQueryChange={setQuery}
        filterCount={activeFilters.length}
        onClearFilters={() => browse({ filters: emptyGalleryFilters, originalsOnly: false })}
        actions={
          sorting && (
            <SortMenu
              label={`Sort ${label}`}
              groups={gallerySortGroups}
              value={sorting.value}
              onChange={(value) => {
                browser.scroll.current = 0;
                viewport?.scrollTo({ top: 0 });
                sorting.onChange(value);
              }}
            />
          )
        }
        filters={
          <GalleryFilterPanel
            {...filterProps}
            rating
            toggles={
              !uploads && (
                <ShowToggles
                  {...filterProps}
                  originalsOnly={originalsOnly}
                  onOriginalsOnly={(originalsOnly) => browse({ originalsOnly })}
                />
              )
            }
          />
        }
      />
      {notice}
      {/* Loading and empty states fill the space under the header, centred in it. */}
      {listing.isPending && !leadingTile ? (
        <LoadingState fill label={kind === "video" ? "Loading Videos" : "Loading Images"} />
      ) : listing.error && !listing.data && !leadingTile ? (
        <Alert color="red">{listing.error.message}</Alert>
      ) : !items.length && !leadingTile ? (
        <EmptyState fill action={morePages}>
          {search ? "No matches." : kind === "video" ? "No videos." : "No images."}
        </EmptyState>
      ) : (
        <ScrollArea.Autosize
          style={{ flex: 1, minHeight: 0 }}
          viewportRef={setViewport}
          onScrollPositionChange={({ y }) => {
            if (!restoreScroll.current) browser.scroll.current = y;
          }}
        >
          <PickerGrid label={`${label} Choices`} ref={grid} style={style}>
            {first === 0 && leadingTile}
            {shown.map((item, offset) => {
              const index = start + offset;
              const title = name(item, index);
              const { label, selected, disabled } = tile(item, title);
              return (
                <ChoiceTile
                  key={item.id}
                  item={item}
                  index={index}
                  title={title}
                  label={label}
                  selected={selected}
                  disabled={disabled}
                  kind={kind}
                  uploads={uploads}
                  latest={latest}
                />
              );
            })}
          </PickerGrid>
          {leadingTile &&
            (listing.isPending ? (
              <LoadingState label={kind === "video" ? "Loading Videos" : "Loading Images"} />
            ) : listing.error && !listing.data ? (
              <Alert color="red">{listing.error.message}</Alert>
            ) : !items.length ? (
              <EmptyState fill>
                {search ? "No matches." : "Upload, paste or drop images."}
              </EmptyState>
            ) : null)}
          {morePages}
        </ScrollArea.Autosize>
      )}
      {preview.element}
    </>
  );
}

/**
 * One choice, memoised on its values: a scroll changes which tiles show, not the tiles, and their
 * taps read the latest choices through `latest`.
 */
const ChoiceTile = memo(function ChoiceTile({
  item,
  index,
  title,
  label,
  selected,
  disabled,
  kind,
  uploads,
  latest,
}: {
  item: MediaItem;
  index: number;
  title: string;
  label: string;
  selected: boolean;
  disabled: boolean;
  kind: "image" | "video";
  uploads: boolean;
  latest: RefObject<{
    tile: TileChoice;
    items: MediaItem[];
    preview: ReturnType<typeof useMediaPreview>;
  }>;
}) {
  return (
    <PickerTile
      label={label}
      selected={selected}
      disabled={disabled}
      onToggle={() => latest.current.tile(item, title).onToggle()}
      title={uploads ? item.source?.title || item.filename || title : undefined}
      image={item.thumbnailUrl || (kind === "image" ? item.url : undefined)}
      mediaOverlay={<VideoDurationBadge duration={videoDuration(item)} />}
      drag={[galleryReferenceType, JSON.stringify({ id: item.id, type: item.type })]}
      preview={{
        // A result's title names its tile already.
        label: item.uploaded ? `Preview ${title}` : "Preview",
        image: {
          src: kind === "video" ? item.thumbnailUrl || item.url : item.url,
          alt: title,
          aspect: item.width && item.height ? `${item.width} / ${item.height}` : undefined,
        },
        open: () => latest.current.preview.open(latest.current.items, index),
      }}
    />
  );
});
