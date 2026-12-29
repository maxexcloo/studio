/** The height of a band, the unit the masonry virtualises. */
export const BAND = 400;

/** An item where the masonry places it, down the whole of it. */
export type PlacedTile<T> = {
  key: string;
  item: T;
  /** Its place in the list, which its element keeps among the others. */
  at: number;
  left: number;
  top: number;
  width: number;
  height: number;
};

/**
 * The tiles starting in the bands `seen`, in the list's order. A tile unchanged since `was` keeps its
 * object, so nothing in it runs again, and one a picture's shape moved to another band stays one tile.
 */
export function visibleTiles<T>(
  bands: PlacedTile<T>[][],
  seen: number[],
  was: PlacedTile<T>[] = [],
): PlacedTile<T>[] {
  const before = new Map(was.map((t) => [t.key, t]));
  return seen
    .flatMap((band) => bands[band] ?? [])
    .toSorted((a, b) => a.at - b.at)
    .map((t) => {
      const b = before.get(t.key);
      return b &&
        b.item === t.item &&
        b.at === t.at &&
        b.left === t.left &&
        b.top === t.top &&
        b.width === t.width &&
        b.height === t.height
        ? b
        : t;
    });
}
