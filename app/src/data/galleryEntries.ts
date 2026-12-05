// What Gallery's grid holds: media, plus failed runs at the time they failed so they can be
// selected and retried together, as legacy's gallery showed them.
import type { StoreJob } from "studio-web/types";

import type { GridSection } from "@/ui/types";

import { dayLabel, type MediaItem } from "./media";

export type Entry =
  | { createdAt: number; item: MediaItem; key: string; type: "media" }
  | { createdAt: number; job: StoreJob; key: string; type: "failed" };

export const mediaKey = (id: number) => `m${id}`;
export const failedKey = (id: number) => `f${id}`;

/**
 * Media in the list's order, with failed runs placed among them. A run older than everything
 * loaded waits for the page that reaches its time, unless the list is complete.
 */
export function entriesOf(
  items: MediaItem[],
  failed: StoreJob[],
  { complete, oldest }: { complete: boolean; oldest: boolean },
): Entry[] {
  const media: Entry[] = items.map((item) => ({
    createdAt: item.createdAt,
    item,
    key: mediaKey(item.id),
    type: "media",
  }));
  const last = items.at(-1)?.createdAt;
  const reached = (time: number) =>
    complete || last === undefined || (oldest ? time <= last : time >= last);
  const runs: Entry[] = failed
    .filter((job) => reached(job.createdAt))
    .map((job) => ({ createdAt: job.createdAt, job, key: failedKey(job.id), type: "failed" }));
  if (runs.length === 0) return media;
  const order = oldest ? 1 : -1;
  return [...media, ...runs].sort((a, b) => order * (a.createdAt - b.createdAt));
}

/** Day sections for a list by date; one titled section for any other order. */
export function sectionsOf(entries: Entry[], byDate: boolean, title: string) {
  if (!byDate) return entries.length ? [{ items: entries, key: "all", title }] : [];
  const days: GridSection<Entry>[] = [];
  for (const entry of entries) {
    const day = dayLabel(entry.createdAt);
    const previous = days.at(-1);
    if (previous?.title === day) previous.items.push(entry);
    else days.push({ items: [entry], key: day, title: day });
  }
  return days;
}
