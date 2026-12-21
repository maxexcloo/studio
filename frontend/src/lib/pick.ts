/**
 * A selection after a press on `id`, as tiles everywhere take it: with `range` (Shift), everything
 * from the last press to it joins; otherwise it toggles.
 */
export function pick<T>(
  selected: Iterable<T>,
  order: T[],
  id: T,
  last: T | undefined,
  range: boolean,
) {
  const next = new Set(selected);
  const from = last === undefined ? -1 : order.indexOf(last),
    to = order.indexOf(id);
  if (range && from >= 0 && to >= 0)
    for (const x of order.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(x);
  else if (!next.delete(id)) next.add(id);
  return next;
}
