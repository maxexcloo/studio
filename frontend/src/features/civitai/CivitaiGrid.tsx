import { Badge, Button, Center, Checkbox, Text, UnstyledButton } from "@mantine/core";
import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";

import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { useGridRows } from "../gallery/gridLayout";
import { videoDuration } from "../gallery/mediaLabels";
import { MorePages } from "../gallery/MorePages";
import { VideoDurationBadge } from "../gallery/VideoDurationBadge";
import type { CivitaiPicture } from "./queries";

import classes from "./Civitai.module.css";

interface CivitaiTile {
  key: number;
  /** The tile's accessible name, which says what opening it shows. */
  label: string;
  picture?: CivitaiPicture;
  title: string;
  detail: string;
}

/** A thumbnail that loads as it nears the view and plays nothing; a video shows its first frame. */
export function CivitaiThumbnail({ picture }: { picture?: CivitaiPicture }) {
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
      {picture && <VideoDurationBadge duration={videoDuration(picture)} />}
      {picture?.type === "video" && (
        <Badge className={classes.badge} variant="default" leftSection={<icons.video size={12} />}>
          Video
        </Badge>
      )}
    </span>
  );
}

/**
 * One Civitai listing: equal tiles in a virtualised grid that scrolls on its own, loading further
 * pages as its end nears.
 */
export function CivitaiGrid({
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
  tiles: CivitaiTile[];
  empty: string;
  onOpen: (index: number) => void;
  manualPaging?: boolean;
  selected?: Set<number>;
  selectingDisabled?: boolean;
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const { columns, pitch, first, last, style } = useGridRows(grid, tiles.length, scroller);
  const measured = pitch > 0;
  useLayoutEffect(() => {
    if (measured && scroller) scroller.scrollTop = positions.get(results) ?? 0;
  }, [measured, positions, results, scroller]);
  const start = first * columns;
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
              <CivitaiThumbnail picture={tile.picture} />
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
