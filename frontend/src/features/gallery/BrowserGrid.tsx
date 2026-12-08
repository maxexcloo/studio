import { Badge, Button, Center, Checkbox, Text, UnstyledButton } from "@mantine/core";
import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { iconSizes } from "../../theme";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { useGridRows } from "./gridLayout";
import { MorePages } from "./MorePages";

import classes from "./Browser.module.css";

/** A site's picture: the full image or video, and a still for tiles. */
export interface BrowserPicture {
  url: string;
  thumbnailUrl: string;
  type: "image" | "video";
  width: number;
  height: number;
  /** How many pictures it leads, such as a Reddit gallery's. */
  count?: number;
}

interface BrowserTile {
  key: number | string;
  /** The tile's accessible name, which says what opening it shows. */
  label: string;
  picture?: BrowserPicture;
  title: string;
  detail: string;
}

/** A thumbnail that loads as it nears the view and plays nothing; a video shows its first frame. */
export function BrowserThumbnail({ picture }: { picture?: BrowserPicture }) {
  return (
    <span className={classes.picture}>
      {picture && (
        <img
          src={picture.thumbnailUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
        />
      )}
      {picture?.type === "video" ? (
        <Badge className={classes.badge} variant="default" leftSection={<icons.video size={12} />}>
          Video
        </Badge>
      ) : (
        (picture?.count ?? 0) > 1 && (
          <Badge
            className={classes.badge}
            variant="default"
            leftSection={<icons.gallery size={iconSizes.xs} />}
          >
            {picture!.count}
          </Badge>
        )
      )}
    </span>
  );
}

/**
 * One listing of an embedded browser (Civitai): equal tiles in a virtualised grid that scrolls on its own, loading further
 * pages as its end nears.
 */
export function BrowserGrid({
  label,
  columns: tileColumns,
  listing,
  results,
  positions,
  tiles,
  empty,
  onOpen,
  manualPaging = false,
  selected,
  selectingDisabled = false,
}: {
  label: string;
  columns: number;
  listing: UseInfiniteQueryResult;
  /** The listing's search and filters, which reset a failed page's Retry. */
  results: string;
  positions: Map<string, number>;
  tiles: BrowserTile[];
  empty: string;
  onOpen: (index: number) => void;
  manualPaging?: boolean;
  selected?: ReadonlySet<number | string>;
  selectingDisabled?: boolean;
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const { columns, pitch, first, last, style } = useGridRows(grid, tiles.length, scroller);
  const measured = pitch > 0;
  useLayoutEffect(() => {
    if (measured && scroller)
      scroller.scrollTo({ top: positions.get(results) ?? 0, behavior: "instant" });
  }, [measured, positions, results, scroller]);
  const start = first * columns;
  // Thumbnails three screens past the rendered rows load before their tiles mount, so tiles
  // scrolled to already have them.
  const warmed = useRef(new Set<string>());
  useEffect(() => {
    if (!pitch || !scroller) return;
    const rows = Math.ceil((3 * scroller.clientHeight) / pitch);
    for (const tile of tiles.slice(last * columns, (last + rows) * columns)) {
      const url = tile.picture?.thumbnailUrl;
      if (!url || warmed.current.has(url)) continue;
      warmed.current.add(url);
      const image = new Image();
      image.referrerPolicy = "no-referrer";
      image.src = url;
    }
  }, [columns, last, pitch, scroller, tiles]);
  const morePages =
    manualPaging && listing.hasNextPage && !listing.isFetchNextPageError ? (
      <Center>
        <Button
          variant="default"
          disabled={listing.isFetching}
          onClick={() => void listing.fetchNextPage({ cancelRefetch: false })}
        >
          Load More
        </Button>
      </Center>
    ) : (
      <MorePages
        listing={listing}
        results={results}
        root={tiles.length ? scroller : null}
        paused={manualPaging}
      />
    );
  if (listing.isPending) return <LoadingState fill label={`Loading ${label}`} />;
  if (listing.error && !listing.data)
    return <LoadFailed error={listing.error}>{label} couldn't be loaded.</LoadFailed>;
  if (!tiles.length) return <EmptyState action={morePages}>{empty}</EmptyState>;
  return (
    <div
      ref={setScroller}
      className={classes.scroller}
      data-scroll-owner
      onScroll={(event) => positions.set(results, event.currentTarget.scrollTop)}
    >
      <div
        ref={grid}
        className={classes.grid}
        role="list"
        aria-label={label}
        style={{ ...style, gridTemplateColumns: `repeat(${tileColumns}, minmax(0, 1fr))` }}
      >
        {tiles.slice(start, last * columns).map((tile, offset) => (
          <div key={tile.key} role="listitem" className={classes.tileWrap}>
            <UnstyledButton
              className={classes.tile}
              aria-pressed={selected && selected.has(tile.key)}
              disabled={selectingDisabled}
              aria-label={tile.label}
              aria-description={tile.detail}
              onClick={() => onOpen(start + offset)}
            >
              <BrowserThumbnail picture={tile.picture} />
              <Text size="sm" fw={500} truncate>
                {tile.title}
              </Text>
              <Text size="xs" c="dimmed" truncate>
                {tile.detail}
              </Text>
            </UnstyledButton>
            {selected && (
              <Checkbox
                className={classes.select}
                aria-label={`Select ${tile.label}`}
                checked={selected.has(tile.key)}
                disabled={selectingDisabled}
                onChange={() => onOpen(start + offset)}
              />
            )}
          </div>
        ))}
      </div>
      {morePages}
    </div>
  );
}
