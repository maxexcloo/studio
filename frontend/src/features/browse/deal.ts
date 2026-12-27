/** Which lane each tile was dealt to, by key, in listing order. */
export type Deal = { columns: number; lanes: ReadonlyMap<string, number> };

/** Whether `keys` is the listing of `deal` with some taken out or more joined to its end. */
function continues(deal: Deal, keys: string[]) {
  const order = new Map([...deal.lanes.keys()].map((key, i) => [key, i]));
  let last = -1,
    joined = false;
  for (const key of keys) {
    const at = order.get(key);
    if (at === undefined) joined = true;
    else if (joined || at < last) return false;
    else last = at;
  }
  return last >= 0;
}

/**
 * Deals tiles into lanes, each joining the shortest. A tile `before` dealt keeps its lane while the
 * listing only grows or loses some, so one whose height changes moves only those beneath it.
 */
export function deal(
  tiles: { key: string; height: number }[],
  columns: number,
  gap: number,
  before?: Deal,
) {
  const kept =
    before?.columns === columns &&
    continues(
      before,
      tiles.map((t) => t.key),
    )
      ? before.lanes
      : undefined;
  const heights = Array<number>(columns).fill(0);
  const lanes = new Map<string, number>();
  const tops = tiles.map(({ key, height }) => {
    const lane = kept?.get(key) ?? heights.indexOf(Math.min(...heights));
    const top = heights[lane]!;
    heights[lane] = top + height + gap;
    lanes.set(key, lane);
    return top;
  });
  return { columns, lanes, tops, height: Math.max(0, Math.max(...heights) - gap) };
}

const MAX_DEALS = 20;
const deals = new Map<string, Deal>();
/** The last deal of the listing that starts with `first`, so coming back to it finds it as it was. */
export const dealt = (columns: number, first?: string) => deals.get(`${columns}:${first}`);
export function rememberDeal(first: string, made: Deal) {
  const key = `${made.columns}:${first}`;
  deals.delete(key);
  if (deals.size >= MAX_DEALS) deals.delete(deals.keys().next().value!);
  deals.set(key, made);
}
