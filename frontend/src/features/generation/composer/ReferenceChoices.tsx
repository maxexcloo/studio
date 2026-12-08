import { Alert, ScrollArea } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  type ReactNode,
  type RefObject,
  memo,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { composerQueries, type MediaFilter, useMediaList } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import { EmptyState } from "../../../ui/EmptyState";
import { LoadingState } from "../../../ui/LoadingState";
import { SortMenu } from "../../../ui/SortMenu";
import { useRemembered } from "../../auth/useRemembered";
import { useFilterChips } from "../../gallery/FilterPanel";
import {
  emptyFilters,
  type GalleryFilters,
  type Sort,
  sortGroups,
} from "../../gallery/galleryState";
import { useGridRows } from "../../gallery/gridLayout";
import { pictureItem, useMediaPreview } from "../../gallery/MediaPreview";
import { MorePages } from "../../gallery/MorePages";
import { PickerHeader } from "../Picker";
import { PickerGrid } from "../PickerGrid";
import { PickerTile } from "../PickerTile";
import { galleryFilter, ReferenceFilters } from "./ReferenceFilters";
import { galleryReferenceType } from "./referenceInput";
import { mediaFile, mediaThumb } from "./referenceMedia";

export type ReferenceTab = "gallery" | "uploads";

/** Kept by the chip while it is mounted, so closing the popup keeps the browsing place. */
export type ReferenceBrowsing = {
  tab: ReferenceTab;
  query: string;
  filters: GalleryFilters;
  scroll: RefObject<number>;
};

const tabs: { value: ReferenceTab; label: string }[] = [
  { label: "Gallery", value: "gallery" },
  { label: "Uploads", value: "uploads" },
];

const title = (item: StoreMedia) => item.title || item.prompt || `Image ${item.id}`;

export type TileChoice = (
  item: StoreMedia,
  name: string,
) => {
  label: string;
  selected: boolean;
  disabled: boolean;
  onToggle: () => void;
};

/** The account's finished images, searched in the Gallery tab or its uploaded references. */
function useChoices(tab: ReferenceTab, filter: MediaFilter, query: string, enabled: boolean) {
  const gallery = useMediaList(filter, { enabled: enabled && tab === "gallery" });
  const uploads = useInfiniteQuery({
    ...composerQueries.references(),
    enabled: enabled && tab === "uploads",
  });
  if (tab === "gallery") return { items: gallery.items, listing: gallery };
  const terms = query.trim().toLowerCase();
  const items = (uploads.data?.pages ?? [])
    .flatMap((page) => page.items ?? [])
    .filter((item) => !terms || title(item).toLowerCase().includes(terms));
  return { items, listing: uploads };
}

/**
 * The pictures to choose references from: tabs, search and sort over a virtualised grid that keeps
 * its scroll place. Uploads leads with `uploadTile`. Render inside a flex column bounding its height.
 */
export function ReferenceChoices({
  browsing,
  onBrowse,
  enabled,
  notice,
  uploadTile,
  tile,
  onLayer,
}: {
  browsing: ReferenceBrowsing;
  onBrowse: (patch: Partial<Omit<ReferenceBrowsing, "scroll">>) => void;
  enabled: boolean;
  notice?: ReactNode;
  uploadTile: ReactNode;
  tile: TileChoice;
  onLayer: (open: boolean) => void;
}) {
  const [sort, setSort] = useRemembered<Sort>("reference-media-sort", "newest");
  const scrollRef = browsing.scroll;
  const [query, setQuery] = useState(browsing.query);
  const [search] = useDebouncedValue(query, 250);
  const searched = useEffectEvent((query: string) => {
    if (query === browsing.query) return;
    scrollRef.current = 0;
    onBrowse({ query });
  });
  useLayoutEffect(() => searched(search), [search]);
  const uploads = browsing.tab === "uploads";
  const filter = galleryFilter(search, browsing.filters, sort);
  const filters = (value: GalleryFilters) => {
    scrollRef.current = 0;
    onBrowse({ filters: value });
  };
  const filterCount = useFilterChips(browsing.filters, filters).length;
  const { items, listing } = useChoices(browsing.tab, filter, search, enabled);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const leading = uploads ? 1 : 0;
  const { columns, first, last, pitch, style } = useGridRows(
    grid,
    items.length + leading,
    viewport,
  );
  const start = Math.max(0, first * columns - leading);
  const shown = items.slice(start, Math.max(0, last * columns - leading));
  const restore = useRef(true);
  useLayoutEffect(() => {
    if (!viewport) restore.current = true;
    else if (restore.current && items.length && pitch) {
      viewport.scrollTo({ top: scrollRef.current, behavior: "instant" });
      restore.current = false;
    }
  }, [viewport, items.length, pitch, scrollRef]);
  const preview = useMediaPreview();
  const layer = useEffectEvent(onLayer);
  useLayoutEffect(() => layer(preview.opened), [preview.opened]);
  const latest = useRef({ items, preview, tile });
  latest.current = { items, preview, tile };
  const kind = uploads ? "Uploads" : "Gallery";
  const more = (
    <MorePages
      listing={listing}
      results={JSON.stringify([filter, browsing.tab])}
      root={items.length ? viewport : null}
    />
  );
  return (
    <>
      <PickerHeader
        label="References"
        tabs={[tabs]}
        tab={browsing.tab}
        onTabChange={(tab) => {
          scrollRef.current = 0;
          onBrowse({ tab });
        }}
        searched={kind}
        query={query}
        onQueryChange={setQuery}
        filters={
          !uploads && (
            <ReferenceFilters filter={filter} value={browsing.filters} onChange={filters} />
          )
        }
        filterCount={filterCount}
        onClearFilters={() => filters(emptyFilters)}
        actions={
          !uploads && (
            <SortMenu
              label="Sort References"
              groups={sortGroups}
              value={sort}
              onChange={(value) => {
                scrollRef.current = 0;
                viewport?.scrollTo({ top: 0 });
                setSort(value);
              }}
            />
          )
        }
      />
      {notice}
      {listing.isPending && !uploads ? (
        <LoadingState fill label="Loading Images" />
      ) : listing.error && !listing.data && !uploads ? (
        <Alert color="red">{listing.error.message}</Alert>
      ) : !items.length && !uploads ? (
        <EmptyState fill action={more}>
          {search ? "No matches." : "No images."}
        </EmptyState>
      ) : (
        <ScrollArea.Autosize
          style={{ flex: 1, minHeight: 0 }}
          viewportRef={setViewport}
          onScrollPositionChange={({ y }) => {
            if (!restore.current) scrollRef.current = y;
          }}
        >
          <PickerGrid label="References Choices" ref={grid} style={style}>
            {first === 0 && uploads && uploadTile}
            {shown.map((item, offset) => {
              const index = start + offset;
              const choice = tile(item, title(item));
              return (
                <ChoiceTile
                  key={item.id}
                  item={item}
                  index={index}
                  {...choice}
                  uploads={uploads}
                  latest={latest}
                />
              );
            })}
          </PickerGrid>
          {uploads &&
            (listing.isPending ? (
              <LoadingState label="Loading Images" />
            ) : listing.error && !listing.data ? (
              <Alert color="red">{listing.error.message}</Alert>
            ) : (
              !items.length && (
                <EmptyState fill>
                  {search ? "No matches." : "Upload, paste or drop images."}
                </EmptyState>
              )
            ))}
          {more}
        </ScrollArea.Autosize>
      )}
      {preview.element}
    </>
  );
}

/** One choice, memoised on its values; its tap reads the latest choices through `latest`. */
const ChoiceTile = memo(function ChoiceTile({
  item,
  index,
  label,
  selected,
  disabled,
  uploads,
  latest,
}: {
  item: StoreMedia;
  index: number;
  label: string;
  selected: boolean;
  disabled: boolean;
  uploads: boolean;
  latest: RefObject<{
    items: StoreMedia[];
    preview: ReturnType<typeof useMediaPreview>;
    tile: TileChoice;
  }>;
}) {
  const name = title(item);
  return (
    <PickerTile
      label={label}
      selected={selected}
      disabled={disabled}
      onToggle={() => latest.current.tile(item, name).onToggle()}
      title={uploads ? name : undefined}
      image={mediaThumb(item.id)}
      drag={[galleryReferenceType, JSON.stringify({ id: item.id, type: item.kind })]}
      preview={{
        label: uploads ? `Preview ${name}` : "Preview",
        image: {
          alt: name,
          aspect: item.width && item.height ? `${item.width} / ${item.height}` : undefined,
          src: mediaFile(item.id),
        },
        open: () =>
          latest.current.preview.open(
            latest.current.items.map((each) =>
              pictureItem({
                height: each.height,
                id: String(each.id),
                name: title(each),
                thumbnailUrl: mediaThumb(each.id),
                url: mediaFile(each.id),
                width: each.width,
              }),
            ),
            index,
          ),
      }}
    />
  );
});
