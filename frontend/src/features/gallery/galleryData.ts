// The gallery's server data: its list with any date jump, the day index, facet counts, sets and
// the unfinished work shown among the media. Events keep every one current.
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { type MediaFilter, type Preview, queries, useMediaList, usePreviews } from "studio-web";
import type { StoreJob, StoreMedia } from "studio-web/types";

import type { TimelineDay } from "./DateScrubber";
import { summaryFilter } from "./galleryState";
import { dayOf } from "./itemLabels";
import type { GridEntry } from "./MediaGrid";

export type GalleryEntry = GridEntry &
  (
    | { type: "media"; createdAt: number; item: StoreMedia }
    | { type: "work"; createdAt: number; job: StoreJob; output: number; preview?: Preview }
  );

export const mediaKey = (id: number) => `m${id}`;
export const workKey = (job: number, output: number) => `j${job}:${output}`;

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * The list, newest first, or after a date jump the items before `until` with the newer ones
 * paged in above as the top nears (an oldest-first list from the same instant).
 */
export function useGalleryList(filter: MediaFilter, until: number | undefined, enabled: boolean) {
  const older = useMediaList(until ? { ...filter, until: String(until) } : filter, { enabled });
  const newer = useMediaList(
    { ...filter, from: String(until ?? 0), sort: "oldest" },
    { enabled: enabled && until !== undefined },
  );
  // Pages keep their identity until they change, so the items do too and the grid lays out once.
  const items = useMemo(() => {
    const pages = (data: typeof older.data) =>
      (data?.pages ?? []).flatMap((page) => page.items ?? []);
    return until ? pages(newer.data).reverse().concat(pages(older.data)) : pages(older.data);
  }, [until, newer.data, older.data]);
  return { items, newer: until ? newer : undefined, older };
}

/** The day index for the scrubber and the total count, by local day; `fresh` reads it on each use. */
export function useTimeline(filter: MediaFilter, enabled: boolean, fresh = false) {
  const timeline = useQuery({
    ...queries.timeline({ ...summaryFilter(filter), period: "day", timeZone }),
    enabled,
    ...(fresh && { staleTime: 0 }),
  });
  const periods = timeline.data ?? [];
  const days: TimelineDay[] = periods
    .filter((each) => each.period !== "undated")
    .map((each) => ({ count: each.items, day: each.period }));
  const total = timeline.data && periods.reduce((sum, each) => sum + each.items, 0);
  return { days, refetch: timeline.refetch, total };
}

/**
 * Each facet's values with how many items have them. Facet choices are left out, so every value
 * stays offered while others in its facet are chosen. They load only while the filter panel is
 * open, and afresh each time it opens.
 */
export function useFacets(filter: MediaFilter, enabled: boolean) {
  const {
    aspect: _aspect,
    lora: _lora,
    model: _model,
    origin: _origin,
    size: _size,
    tag: _tag,
    ...rest
  } = summaryFilter(filter);
  return useQuery({ ...queries.facets(rest), enabled, staleTime: 0 });
}

/** Which unfinished work the account shows among its media (Settings › Preferences). */
const shownPhases = {
  none: [],
  queued: ["queued", "running", "cancelling"],
  running: ["running", "cancelling"],
};

/**
 * Unfinished and failed runs of this kind as tiles, one per output, at the time they started.
 * Failed runs show whatever the preference; Dream's own work stays in Dream.
 */
export function useWork(kind: string, show: keyof typeof shownPhases, enabled: boolean) {
  const jobs = useQuery({ ...queries.queueJobs(), enabled }).data;
  const previews = usePreviews();
  return useMemo(() => {
    const phases = ["failed", ...shownPhases[show]];
    return (jobs ?? [])
      .filter((job) => job.kind === kind && job.origin !== "dream" && phases.includes(job.status))
      .flatMap((job) => {
        const outputs = job.status === "failed" ? 1 : (job.requestSummary?.count ?? 1);
        return Array.from({ length: outputs }, (_, output): GalleryEntry => {
          const [width, height] = (job.requestSummary?.size ?? "1024x1024").split("x").map(Number);
          return {
            createdAt: job.createdAt,
            day: "",
            height: height || 1024,
            job,
            key: workKey(job.id, output),
            output,
            preview: previews[job.id]?.find((each) => each.index === output),
            type: "work",
            width: width || 1024,
          };
        });
      });
  }, [jobs, previews, kind, show]);
}

/**
 * Media and work in the list's order. Work older than everything loaded waits for the page that
 * reaches its time, unless the list is complete.
 */
export function entriesOf(
  items: StoreMedia[],
  work: GalleryEntry[],
  { byDay, complete, oldest }: { byDay: boolean; complete: boolean; oldest: boolean },
): GalleryEntry[] {
  const media: GalleryEntry[] = items.map((item) => ({
    createdAt: item.createdAt,
    day: byDay ? dayOf(item.createdAt) : "",
    height: item.height,
    item,
    key: mediaKey(item.id),
    type: "media",
    width: item.width,
  }));
  if (!work.length) return media;
  const last = items.at(-1)?.createdAt;
  const reached = (time: number) =>
    complete || last === undefined || (oldest ? time <= last : time >= last);
  const placed = work
    .filter((entry) => reached(entry.createdAt))
    .map((entry) => ({ ...entry, day: byDay ? dayOf(entry.createdAt) : "" }));
  const order = oldest ? 1 : -1;
  return [...media, ...placed].sort((a, b) => order * (a.createdAt - b.createdAt));
}
