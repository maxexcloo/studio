import { type KeyboardEvent, type ReactNode, memo } from "react";

import { lineMinWidth } from "./gridLayout";
import type { GridEntry, TileSlot } from "./MediaGrid";

const sameItems = (before: readonly unknown[], after: readonly unknown[]) =>
  before.length === after.length && before.every((value, index) => Object.is(value, after[index]));

const sameEntry = (before: GridEntry, after: GridEntry) =>
  sameItems(Object.values(before), Object.values(after));

/**
 * Whether a placed tile's props are unchanged. An entry is rebuilt with every page and job event,
 * so it compares by what it holds (its item, job and preview), and the state item by item.
 */
export const sameCell = (before: CellProps, after: CellProps) =>
  (Object.keys(after) as (keyof CellProps)[]).every((key) =>
    key === "entry"
      ? sameEntry(before.entry, after.entry)
      : key === "state"
        ? sameItems(before.state, after.state)
        : Object.is(before[key], after[key]),
  );

export interface CellProps {
  entry: GridEntry;
  left: number;
  top: number;
  width: number;
  height: number;
  eager: boolean;
  /** What sets the entry apart from its neighbours, shown under its tile. */
  line?: string;
  state: readonly unknown[];
  onArrow: (key: string, event: KeyboardEvent<HTMLElement>) => void;
  renderTile: (entry: GridEntry, slot: TileSlot) => ReactNode;
}

/**
 * One placed tile. Memoised: a scroll changes which tiles are placed, not the tiles themselves, so
 * only those entering the window render, and a selection or menu change renders only its tiles.
 * Every other prop is a value or a stable callback.
 */
export const GridCell = memo(function GridCell({
  entry,
  left,
  top,
  width,
  height,
  eager,
  line,
  onArrow,
  renderTile,
}: CellProps) {
  return (
    <div
      role="listitem"
      style={{
        position: "absolute",
        top: 0,
        left,
        width,
        height,
        transform: `translateY(${top}px)`,
      }}
    >
      {renderTile(entry, {
        style: { width: "100%", height: "100%" },
        eager,
        large: width * window.devicePixelRatio > 640,
        line: width >= lineMinWidth ? line : undefined,
        onKeyDown: (event) => onArrow(entry.key, event),
      })}
    </div>
  );
}, sameCell);
