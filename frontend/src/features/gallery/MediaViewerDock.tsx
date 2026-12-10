import { SegmentedControl } from "@mantine/core";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo } from "react";
import { queries } from "studio-web";
import type { StoreJob, StoreMedia } from "studio-web/types";

import { ActionBarSurface } from "../../ui/ActionBar";
import { useRemembered } from "../auth/useRemembered";
import { mediaTitle } from "./ViewerPicture";
import { type StripEntry, ViewerStrip } from "./ViewerStrip";

import classes from "./MediaViewer.module.css";

const unfinished = ["queued", "running", "cancelling", "failed"];

/**
 * An item's versions, oldest first, with its runs still queued, running or failed before them:
 * Studio lists the versions; runs from any version wait in the queue until they save.
 */
export function useVersions(item: StoreMedia) {
  const versions = useQuery(queries.versions(item.id)).data ?? [item];
  const jobs = useQuery(queries.queueJobs()).data ?? [];
  const members = new Set(versions.map(({ id }) => id));
  const runs = jobs
    .filter((job) => job.parentId !== undefined && members.has(job.parentId))
    .filter((job) => unfinished.includes(job.status))
    .sort((a, b) => a.id - b.id);
  return { versions, runs };
}

/** Each version's generations from the original, marked only where the tree branches. */
function depths(versions: StoreMedia[]) {
  const byId = new Map(versions.map((version) => [version.id, version]));
  const depth = (version: StoreMedia): number =>
    version.parentId && byId.has(version.parentId) ? 1 + depth(byId.get(version.parentId)!) : 0;
  const parents = versions.flatMap(({ parentId }) => (parentId ? [parentId] : []));
  const branched = new Set(parents).size < parents.length;
  return (version: StoreMedia) => (branched ? depth(version) : undefined);
}

type Show = "results" | "set" | "versions";
const showLabels: Record<Show, string> = { results: "Results", set: "Run", versions: "Versions" };

/**
 * What the viewer's one strip shows and ←/→ step through: the gallery's results, the item's run
 * or its versions (newest first, as the strip lists them). The choice is remembered; an item
 * without the chosen one falls back to the first it has.
 */
export function useViewerShow(item: StoreMedia, results: StoreMedia[]) {
  const { versions, runs } = useVersions(item);
  const set = useInfiniteQuery({
    ...queries.media({ set: item.setId ? String(item.setId) : undefined }),
    enabled: !!item.setId,
  });
  const members = useMemo(
    () => (item.setId ? (set.data?.pages ?? []).flatMap((page) => page.items ?? []) : []),
    [item.setId, set.data],
  );
  const newest = useMemo(() => [...versions].reverse(), [versions]);
  const lists: Record<Show, StoreMedia[]> = { results, set: members, versions: newest };
  const available = (Object.keys(lists) as Show[]).filter((key) =>
    key === "results"
      ? results.length > 1 && results.some(({ id }) => id === item.id)
      : lists[key].length + (key === "versions" ? runs.length : 0) > 1,
  );
  const [chosen, setShow] = useRemembered<Show>("viewer-show", "results");
  const show = available.includes(chosen) ? chosen : available[0];
  return { available, items: show ? lists[show] : results, runs, setShow, show, versions };
}

export type ViewerShow = ReturnType<typeof useViewerShow>;

/** The viewer's strip, with a Show switch where the item has more than one, over its actions. */
export function MediaViewerDock({
  item,
  show,
  shownRun,
  showThumbnails,
  choose,
  chooseRun,
  actions,
}: {
  item: StoreMedia;
  show: ViewerShow;
  /** The run the stage shows in place of the item. */
  shownRun?: number;
  showThumbnails: boolean;
  choose: (item: StoreMedia) => void;
  chooseRun: (job: StoreJob) => void;
  actions: ReactNode;
}) {
  const { versions, runs } = show;
  const current = shownRun === undefined ? `media:${item.id}` : `job:${shownRun}`;
  const depth = depths(versions);
  const index = show.items.findIndex(({ id }) => id === item.id);
  const strips: Record<Show, { label: string; entries: StripEntry[] }> = {
    results: {
      label: "Gallery Results",
      entries: show.items.slice(Math.max(0, index - 4), index + 5).map((result) => ({
        key: `media:${result.id}`,
        media: result,
        label: `Show ${mediaTitle(result)}`,
        onClick: () => choose(result),
      })),
    },
    set: {
      label: "Run",
      entries: show.items.map((result, place) => ({
        key: `media:${result.id}`,
        media: result,
        label: `Show ${mediaTitle(result)} (${place + 1} of ${show.items.length})`,
        onClick: () => choose(result),
      })),
    },
    versions: {
      label: "Versions",
      entries: [
        ...runs.map((job) => ({
          key: `job:${job.id}`,
          job,
          label: "Version in Progress",
          onClick: () => chooseRun(job),
        })),
        ...show.items.map((version, place) => ({
          key: `media:${version.id}`,
          media: version,
          depth: depth(version),
          label: `Show Version ${versions.length - place}`,
          onClick: () => choose(version),
        })),
      ],
    },
  };
  const strip = show.show && strips[show.show];
  return (
    <div className={classes.dock} data-chrome>
      {showThumbnails && show.available.length > 1 && (
        <SegmentedControl
          className={classes.strip}
          aria-label="Show"
          size="xs"
          // A click hands focus back to the media once the label has focused its radio, so ←/→
          // step through the choice at once; keyboard choices (detail 0) keep it on the switch.
          onClick={(event) =>
            event.detail > 0 &&
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLElement>("[data-viewer-stage]")
                ?.focus({ preventScroll: true }),
            )
          }
          value={show.show}
          onChange={(value) => show.setShow(value as Show)}
          data={show.available.map((value) => ({ value, label: showLabels[value] }))}
        />
      )}
      {showThumbnails && strip && (
        <ViewerStrip label={strip.label} current={current} entries={strip.entries} />
      )}
      <ActionBarSurface dock aria-label="Generation Actions" data-viewer-actions radius="lg">
        {actions}
      </ActionBarSurface>
    </div>
  );
}
