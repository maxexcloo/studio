/** How many marks the scrubber's track holds: more would touch, and each costs every hover of it. */
export const TICKS = 120;

/**
 * The marks of a scrubber's track, from where each day starts along it (0 to 1) and how many items
 * it has: days that start within one mark's reach share it, as long as the busiest of them.
 */
export function ticksOf(days: { items: number }[], starts: number[]) {
  const ticks: { at: number; items: number }[] = [];
  let last = -1;
  for (const [i, { items }] of days.entries()) {
    const at = starts[i]!,
      slot = Math.floor(at * TICKS);
    if (days.length > TICKS && slot === last) {
      const tick = ticks.at(-1)!;
      tick.items = Math.max(tick.items, items);
    } else ticks.push({ at, items });
    last = slot;
  }
  return ticks;
}
