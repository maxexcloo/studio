import { Title } from "@mantine/core";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  memo,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";

import { GridCell } from "./GridCell";
import {
  type Placeable,
  firstAt,
  headingHeight,
  layOut,
  useOpeningOverscan,
  useWindowSpan,
} from "./gridLayout";
import { DateScrubber, type TimelineDay } from "./lazyMedia";
import { dayHeading } from "./mediaLabels";
import { useGalleryLayout, useScrollAnchor } from "./useGalleryLayout";

import classes from "./MediaGrid.module.css";

export interface GridEntry extends Placeable {
  key: string;
}

/** What a placed tile needs from the grid. */
export interface TileSlot {
  style: CSSProperties;
  /** In view now: its picture loads ahead of those just outside. */
  eager: boolean;
  /** Wider than the 512 px thumbnail covers. */
  large: boolean;
  /** Its entry's line, where the tile is wide enough to show it. */
  line?: string;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

const arrows: Record<string, number> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };
// Tiles placed this many screens either side of the view render.
const overscan = 2;
/** Where the grid starts in window scroll coordinates. */
const gridTop = (host: HTMLElement) => host.getBoundingClientRect().top + window.scrollY;

interface GridProps<T extends GridEntry> {
  entries: T[];
  /** What the entries answer: new results lay out afresh. */
  results: string;
  /** After a date jump, the first entry, which changes as newer pages load above. */
  leading?: string;
  measureWindow?: RefObject<(() => void) | null>;
  /** The tile the viewer closed on, to reveal and focus once. */
  focusKey: string | null;
  /** The line under each tile, by entry key. */
  lines: ReadonlyMap<string, string>;
  /** By date: the day index for the scrubber. */
  timeline?: TimelineDay[];
  onDate?: (day: TimelineDay) => void;
  jumpDay?: string;
  seekPending?: boolean;
  /**
   * A stable renderer, which reads changing state itself; `tileState` names what a tile shows of
   * that state, so a change renders only the tiles whose state changed.
   */
  renderTile: (entry: T, slot: TileSlot) => ReactNode;
  tileState: (entry: T) => readonly unknown[];
  /** Pointer handlers for the whole grid, such as a phone's hold. */
  handlers?: Record<string, unknown>;
}

/**
 * A virtualised masonry of every loaded entry. By date, it heads each day and adds the date
 * scrubber. Memoised: the page renders with each viewer step, the grid only as its values change.
 * Tiles mark their focusable control with `data-media-id` set to the entry's key.
 */
export const MediaGrid = memo(function MediaGrid<T extends GridEntry>({
  entries,
  results,
  leading,
  measureWindow,
  focusKey,
  lines,
  timeline,
  onDate,
  jumpDay,
  seekPending,
  renderTile,
  tileState,
  handlers,
}: GridProps<T>) {
  const { columns, host, width, cell, gap, anchor } = useGalleryLayout();
  const gridId = useId();
  const byDay = entries.some((entry) => entry.day);
  const layout = useMemo(
    () => (width ? layOut(entries, columns, cell, gap, lines) : null),
    [entries, columns, cell, gap, lines, width],
  );
  const spread = useOpeningOverscan(overscan);
  const span = useWindowSpan(host, layout?.height || 0, null, spread, measureWindow);
  const places = useMemo(
    () => layout && new Map(layout.tiles.map((tile, index) => [entries[index].key, tile.top])),
    [layout, entries],
  );
  useScrollAnchor(host, places, `${columns}:${width}:${results}`, leading);
  const latest = useRef({ entries, layout });
  latest.current = { entries, layout };
  const indexOf = (key: string) => latest.current.entries.findIndex((entry) => entry.key === key);
  /** Scrolls a tile into view only as far as it must, as a focus move does. */
  const scrollToTile = useCallback(
    (index: number) => {
      const tile = latest.current.layout?.tiles[index];
      if (!tile || !host.current) return;
      const top = gridTop(host.current) + tile.top;
      if (top < window.scrollY) window.scrollTo({ top });
      else if (top + tile.height > window.scrollY + window.innerHeight)
        window.scrollTo({ top: top + tile.height - window.innerHeight });
    },
    [host],
  );
  const pendingFocus = useRef<string | null>(null);
  const focusTile = useCallback(
    (key: string) => {
      const control = host.current?.querySelector<HTMLElement>(
        `[data-media-id="${CSS.escape(key)}"]`,
      );
      pendingFocus.current = control ? null : key;
      control?.focus({ preventScroll: true });
      control?.scrollIntoView({ block: "nearest" });
    },
    [host],
  );
  useLayoutEffect(() => {
    if (pendingFocus.current) focusTile(pendingFocus.current);
  });
  const onArrow = useCallback(
    (key: string, event: KeyboardEvent<HTMLElement>) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const index = indexOf(key) + (arrows[event.key] ?? 0);
      const next = arrows[event.key] && latest.current.entries[index];
      if (!next) return;
      event.preventDefault();
      scrollToTile(index);
      focusTile(next.key);
    },
    [scrollToTile, focusTile],
  );
  useLayoutEffect(() => {
    if (!layout) return;
    anchor((key) => {
      const tile = layout.tiles[indexOf(key)];
      return tile && host.current
        ? { start: gridTop(host.current) + tile.top, size: tile.height }
        : undefined;
    });
  }, [layout, anchor, host]);
  // A removal passes focus to the next tile without moving the gallery.
  const focused = useRef<string | null>(null);
  const shown = useRef(entries);
  useLayoutEffect(() => {
    const was = focused.current;
    const before = shown.current;
    shown.current = entries;
    if (!was || document.activeElement !== document.body || indexOf(was) >= 0) return;
    const index = before.findIndex((entry) => entry.key === was);
    const next = index < 0 ? undefined : entries[Math.min(index, entries.length - 1)];
    if (next) focusTile(next.key);
  }, [entries, focusTile]);
  // The tile the viewer closed on comes into view once, not whenever the layout changes.
  const shownFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!focusKey) return void (shownFocus.current = null);
    if (!layout || shownFocus.current === focusKey) return;
    const index = indexOf(focusKey);
    if (index < 0) return;
    shownFocus.current = focusKey;
    scrollToTile(index);
    focusTile(focusKey);
  }, [focusKey, focusTile, layout, scrollToTile]);
  const firstTile = layout ? firstAt(layout.tiles, span.top - layout.tallest) : 0;
  const lastTile = layout ? firstAt(layout.tiles, span.bottom) : 0;
  const within = (top: number, height: number) => top < span.bottom && top + height > span.top;
  const visibleTop = span.top + spread * window.innerHeight;
  const visibleBottom = span.bottom - spread * window.innerHeight;
  return (
    <>
      <div
        ref={host}
        id={gridId}
        data-gallery-view
        data-by-day={byDay || undefined}
        className={classes.grid}
        {...handlers}
        onFocus={(event) => {
          const key = (event.target as HTMLElement).closest<HTMLElement>("[data-media-id]")?.dataset
            .mediaId;
          if (key) focused.current = key;
        }}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
            focused.current = null;
        }}
        style={{ height: layout?.height, position: "relative", touchAction: "pan-x pan-y" }}
      >
        {layout?.sections
          .slice(
            firstAt(layout.sections, span.top - headingHeight),
            firstAt(layout.sections, span.bottom),
          )
          .map(
            (section) =>
              section.day &&
              within(section.top, headingHeight) && (
                <Title
                  key={`${section.day}:${section.first}`}
                  order={2}
                  size="h5"
                  className={classes.day}
                  style={{ transform: `translateY(${section.top}px)` }}
                >
                  {dayHeading(section.day)}
                </Title>
              ),
          )}
        {/* Day headings sit beside the list, which holds only its tiles. */}
        <div role="list" style={{ position: "absolute", inset: 0 }}>
          {layout?.tiles.slice(firstTile, lastTile).map((tile, offset) => {
            if (!within(tile.top, tile.height)) return null;
            const entry = entries[firstTile + offset];
            return (
              <GridCell
                key={entry.key}
                entry={entry}
                left={tile.left}
                top={tile.top}
                width={cell}
                height={tile.height}
                eager={tile.top < visibleBottom && tile.top + tile.height > visibleTop}
                line={lines.get(entry.key)}
                onArrow={onArrow}
                state={tileState(entry)}
                renderTile={renderTile as (entry: GridEntry, slot: TileSlot) => ReactNode}
              />
            );
          })}
        </div>
      </div>
      {byDay && layout && (
        <DateScrubber
          host={host}
          gridId={gridId}
          sections={layout.sections}
          height={layout.height}
          timeline={timeline}
          onDate={onDate}
          jumpDay={jumpDay}
          seekPending={seekPending}
          results={results}
        />
      )}
    </>
  );
}) as <T extends GridEntry>(props: GridProps<T>) => ReactNode;
