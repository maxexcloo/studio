import { type KeyboardEvent, type ReactNode, memo } from "react";

import { lineMinWidth } from "./gridLayout";
import type { GridEntry, TileSlot } from "./MediaGrid";

/** Whether a placed tile's props are unchanged, comparing its state item by item. */
export const sameCell = (before: CellProps, after: CellProps) =>
  (Object.keys(after) as (keyof CellProps)[]).every((key) =>
    key === "state"
      ? before.state.length === after.state.length &&
        before.state.every((value, index) => Object.is(value, after.state[index]))
      : Object.is(before[key], after[key]),
  );

export interface CellProps {
  entry: GridEntry;
  left: number;
  top: number;
  width: number;
  height: number;
  eager: boolean;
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
        line: width >= lineMinWidth ? entry.line : undefined,
        onKeyDown: (event) => onArrow(entry.key, event),
      })}
    </div>
  );
}, sameCell);
