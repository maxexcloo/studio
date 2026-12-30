// How long a running job has left, for its tile and its row in Activity.
import { createEffect, createSignal } from "solid-js";

import type { StoreJob } from "../../api/types.gen";
import { onAccountReset } from "../../lib/saved/account-reset";
import { about } from "../../lib/values/format";

// One shared 1-second clock for active countdowns and time-left displays; ticks only while needed.
const [clock, setClock] = createSignal(Date.now());
let watchers = 0;
let timer = 0;
const tick = () => {
  setClock(Date.now());
  if (watchers > 0) timer = window.setTimeout(tick, 1000 - (Date.now() % 1000));
};
const watch = () => {
  if (++watchers === 1) tick();
  return () => {
    if (--watchers === 0) clearTimeout(timer);
  };
};

/** A clock for countdowns and time left, ticking each second only while `active` holds. */
export function useNow(active: () => boolean = () => true) {
  createEffect(active, (on) => (on ? watch() : undefined));
  return clock;
}

/** Each running job's latest progress marks while in view, from which its pace comes. */
export const marks = new Map<number, { at: number; progress: number }[]>();
onAccountReset(() => marks.clear());

/** Milliseconds left at the median pace between a job's marks. */
export function paceLeft(seen: { at: number; progress: number }[], at: number) {
  const paces = seen
    .slice(1)
    .map((m, i) => (m.at - seen[i].at) / (m.progress - seen[i].progress))
    .sort((a, b) => a - b);
  const end = seen.at(-1)!,
    pace = paces[Math.floor(paces.length / 2)];
  return (100 - end.progress) * pace - (at - end.at);
}

/**
 * A running job's time left at the median pace of its last few moves seen, once it has made three,
 * so a model's load or a slow first step doesn't stretch it. Until then, and for a job without
 * steps, what is left of `typical`, its model's usual run time here in milliseconds.
 */
export function timeLeft(job: StoreJob, at: number, typical?: number) {
  const usual = () => {
    const left = typical && job.startedAt ? typical - (at - job.startedAt) : 0;
    return left > 0 ? `${about(left / 1000)} Left` : undefined;
  };
  const seen = marks.get(job.id),
    last = seen?.at(-1);
  if (job.progress <= 0 || !seen || !last || job.progress < last.progress) {
    marks.set(job.id, [{ at, progress: job.progress }]);
    return usual();
  }
  if (job.progress > last.progress) seen.push({ at, progress: job.progress });
  if (seen.length > 5) seen.shift();
  if (seen.length < 4) return usual();
  return `${about(paceLeft(seen, at) / 1000)} Left`;
}
