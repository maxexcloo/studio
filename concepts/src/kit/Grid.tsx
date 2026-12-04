import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";

import type { MediaItem } from "@/media/catalogue";

import { Media } from "./Media";
import { useScrollOwner } from "./Surface";
import { Tile } from "./Tile";

import styles from "./Grid.module.css";

type Placed = {
  height: number;
  index: number;
  item: MediaItem;
  left: number;
  top: number;
  width: number;
};
type Layout = { cells: Placed[]; height: number };

/** How far the last tile of a column may grow (cropping) so the columns end level. */
const EVEN_ENDS = 0.4;

/**
 * Masonry: each item goes into the shortest column, at its own aspect ratio. The last tile of
 * each column then grows to the longest column's end when that crops little, so the grid ends
 * on a straight edge instead of ragged columns.
 */
function layout(items: MediaItem[], width: number, minColumn: number, gap: number): Layout {
  const columns = Math.max(1, Math.floor((width + gap) / (minColumn + gap)));
  const columnWidth = (width - gap * (columns - 1)) / columns;
  const heights = Array.from({ length: columns }, () => 0);
  const last: Placed[] = [];
  const cells = items.map((item, index) => {
    const column = heights.indexOf(Math.min(...heights));
    const height = Math.round((columnWidth * item.height) / item.width);
    const top = heights[column] ?? 0;
    heights[column] = top + height + gap;
    const cell = {
      height,
      index,
      item,
      left: column * (columnWidth + gap),
      top,
      width: columnWidth,
    };
    last[column] = cell;
    return cell;
  });
  const end = Math.max(0, ...heights) - gap;
  for (const cell of last) {
    if (!cell) continue;
    const grow = end - (cell.top + cell.height);
    if (grow > 0 && grow <= cell.height * EVEN_ENDS) cell.height += grow;
  }
  return { cells, height: end };
}

export type GridHandle = {
  /** Scrolls the item into view if it is not, then returns its tile's viewport rect. */
  reveal: (index: number) => DOMRect | undefined;
};

type GridProps = {
  items: MediaItem[];
  label: string;
  /** Columns are as many as fit at this width: small for a gallery, large for a single-column feed. */
  minColumnWidth?: number;
  /** Makes cells pressable tiles, e.g. to open the Viewer. */
  onAction?: (index: number) => void;
  ref?: Ref<GridHandle>;
};

/**
 * A virtualised masonry grid inside its Surface's scroller. Every cell's box is reserved from
 * the item's dimensions, so nothing shifts as media loads; only cells near the viewport render.
 */
export function Grid({ items, label, minColumnWidth = 160, onAction, ref }: GridProps) {
  const owner = useScrollOwner();
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ gap: 0, width: 0 });
  const [view, setView] = useState({ bottom: 0, top: 0 });

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const gap = Number.parseFloat(getComputedStyle(element).columnGap) || 0;
      setSize({ gap, width: entry?.contentRect.width ?? 0 });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Re-render only when the viewport crosses a band of half a screen, not on every scroll event.
  useEffect(() => {
    const scroller = owner?.current;
    const element = root.current;
    if (!scroller || !element) return;
    let band = Number.NaN;
    const update = () => {
      const half = Math.max(1, scroller.clientHeight / 2);
      const offset = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const next = Math.floor(-offset / half);
      if (next === band) return;
      band = next;
      setView({ bottom: (next + 4) * half, top: (next - 1) * half });
    };
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [owner]);

  const { cells, height } = layout(items, size.width, minColumnWidth, size.gap);
  const visible = cells.filter(
    (cell) => cell.top + cell.height >= view.top && cell.top <= view.bottom,
  );

  useImperativeHandle(ref, () => ({
    reveal: (index) => {
      const cell = cells[index];
      const scroller = owner?.current;
      const element = root.current;
      if (!cell || !scroller || !element) return undefined;
      const frame = scroller.getBoundingClientRect();
      const style = getComputedStyle(scroller);
      const top = frame.top + (Number.parseFloat(style.scrollPaddingBlockStart) || 0);
      const bottom = frame.bottom - (Number.parseFloat(style.scrollPaddingBlockEnd) || 0);
      const cellTop = element.getBoundingClientRect().top + cell.top;
      if (cellTop < top || cellTop + cell.height > bottom) {
        scroller.scrollTop += cellTop - (top + bottom - cell.height) / 2;
      }
      const grid = element.getBoundingClientRect();
      return new DOMRect(grid.left + cell.left, grid.top + cell.top, cell.width, cell.height);
    },
  }));

  return (
    <div
      aria-label={label}
      className={styles.grid}
      ref={root}
      role="list"
      style={{ blockSize: height }}
    >
      {visible.map((cell) => (
        <div
          aria-posinset={cell.index + 1}
          aria-setsize={items.length}
          className={styles.cell}
          key={cell.item.id}
          role="listitem"
          style={{
            blockSize: cell.height,
            inlineSize: cell.width,
            translate: `${cell.left}px ${cell.top}px`,
          }}
        >
          {onAction ? (
            <Tile item={cell.item} onPress={() => onAction(cell.index)} />
          ) : (
            <Media item={cell.item} />
          )}
        </div>
      ))}
    </div>
  );
}
