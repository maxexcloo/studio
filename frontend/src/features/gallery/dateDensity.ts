import type { TimelineDay } from "./DateScrubber";

/** The scrubber track's density bands: how many items each stretch of days holds, as a gradient. */
export function dateDensity(days: TimelineDay[]) {
  if (days.length < 2) return;
  // Average adjacent dates when the history exceeds the number of readable bands.
  const bands = Math.min(days.length, 64);
  const density = Array.from({ length: bands }, (_, index) => {
    const start = Math.floor((index * days.length) / bands);
    const end = Math.floor(((index + 1) * days.length) / bands);
    let count = 0;
    for (let day = start; day < end; day++) count += days[day].count;
    return { start, end, level: Math.log1p(count / (end - start)) };
  });
  const peak = Math.max(...density.map(({ level }) => level), 1);
  const stops = density.map(({ start, end, level }) => {
    const alpha = Math.round(14 + (52 * level) / peak);
    const middle = (50 * (start + end)) / days.length;
    const half = `min(1px, ${(12 * (end - start)) / days.length}%)`;
    const first = `calc(${middle}% - ${half})`;
    const last = `calc(${middle}% + ${half})`;
    const colour = `color-mix(in srgb, var(--mantine-primary-color-filled) ${alpha}%, transparent)`;
    return `transparent ${first}, ${colour} ${first} ${last}, transparent ${last}`;
  });
  return `linear-gradient(${stops.join(", ")})`;
}
