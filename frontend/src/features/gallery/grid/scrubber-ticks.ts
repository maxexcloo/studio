/** How many marks the scrubber's track holds: more would touch, and each costs every hover of it. */
export const TICKS = 120;

/**
 * The marks of a scrubber's track, from where each day starts along it (0 to 1) and how many items
 * it has: days that start within one mark's reach share it, as long as the busiest of them. A mark is
 * `busy` where its day has at least twice the items of a usual one, the median.
 */
export function ticksOf(days: { items: number }[], starts: number[]) {
  const usual = days.map((d) => d.items).sort((a, b) => a - b)[Math.floor((days.length - 1) / 2)]!;
  const ticks: { at: number; items: number; busy: boolean }[] = [];
  let last = -1;
  for (const [i, { items }] of days.entries()) {
    const at = starts[i]!,
      slot = Math.floor(at * TICKS);
    if (days.length > TICKS && slot === last) {
      const tick = ticks.at(-1)!;
      tick.items = Math.max(tick.items, items);
      tick.busy ||= items >= 2 * usual;
    } else ticks.push({ at, items, busy: items >= 2 * usual });
    last = slot;
  }
  return ticks;
}
