import type { StoreMedia } from "../../../api/types.gen";
import { type Box, layout } from "../../gallery/layout/layout";

/** The widths a card's tiles are laid out at: [phone, desktop]. They scale to the width it has. */
const WIDTH = [340, 700] as const;
/** The tallest a tile grows before its card stays narrower than the chat's column: [phone, desktop]. */
const TALL = [260, 340] as const;

/** Columns for `count` tiles: two on a phone, else the three or four that leave the fewest gaps. */
export function columnsFor(count: number, large: boolean) {
  if (!large || count < 3) return Math.min(count, 2);
  const gaps = (columns: number) => (columns - (count % columns)) % columns;
  return gaps(4) <= gaps(3) ? 4 : 3;
}

/**
 * Where a card's tiles go, by their shapes: the gallery's own masonry, or its even squares, in a
 * box `width` wide where there is room. Places are shares of the box's width, so the card has its
 * height before it is measured and nothing moves as it is.
 */
export function placed(
  ratios: number[],
  { large, even, gap }: { large: boolean; even: boolean; gap: number },
) {
  const size = large ? 1 : 0;
  const columns = columnsFor(ratios.length, large);
  const shape = even ? 1 : ratios.reduce((sum, r) => sum + r, 0) / ratios.length;
  const width = Math.min(
    WIDTH[size],
    Math.round(columns * TALL[size] * shape + (columns - 1) * gap),
  );
  const cells = ratios.map((ratio, id) => ({
    item: { id, width: ratio, height: 1 } as StoreMedia,
  }));
  const made = layout(cells, width, columns, 0, undefined, false, undefined, undefined, 0, {
    gap,
    line: 0,
    even,
  });
  const share = (px: number) => `${((px / width) * 100).toFixed(3)}cqw`;
  const style = (box: Box) => ({
    left: share(box.left),
    top: share(box.top),
    width: share(box.width),
    height: share(box.height),
  });
  // A card as wide as its column takes all of it, however wide that is.
  return {
    width: width === WIDTH[size] ? "100vw" : `${width}px`,
    height: share(made.height),
    boxes: made.resume.placed.map((p) => style(p.box)),
  };
}
