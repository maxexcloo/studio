import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { queries, useMediaList } from "studio-web";
import type { StoreJob, StoreMedia } from "studio-web/types";

import { ActionBarSurface } from "../../ui/ActionBar";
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

/** Result set, version and nearby gallery strips over the item's actions. */
export function MediaViewerDock({
  item,
  shownRun,
  nearby,
  showThumbnails,
  choose,
  chooseRun,
  actions,
}: {
  item: StoreMedia;
  /** The run the stage shows in place of the item. */
  shownRun?: number;
  nearby?: StoreMedia[];
  showThumbnails: boolean;
  choose: (item: StoreMedia) => void;
  chooseRun: (job: StoreJob) => void;
  actions: ReactNode;
}) {
  const { versions, runs } = useVersions(item);
  const set = useMediaList({ set: item.setId }, { enabled: showThumbnails && item.setId !== "" });
  const current = shownRun === undefined ? `media:${item.id}` : `job:${shownRun}`;
  const depth = depths(versions);
  const versionEntries: StripEntry[] = [
    ...runs.map((job) => ({
      key: `job:${job.id}`,
      job,
      label: "Version in Progress",
      onClick: () => chooseRun(job),
    })),
    ...[...versions].reverse().map((version, index) => ({
      key: `media:${version.id}`,
      media: version,
      depth: depth(version),
      label: `Show Version ${versions.length - index}`,
      onClick: () => choose(version),
    })),
  ];
  const members = item.setId ? set.items : [];
  return (
    <div className={classes.dock} data-chrome>
      {nearby && (
        <ViewerStrip
          label="Gallery Results"
          current={current}
          entries={nearby.map((result) => ({
            key: `media:${result.id}`,
            media: result,
            label: `Show ${mediaTitle(result)}`,
            onClick: () => choose(result),
          }))}
        />
      )}
      {showThumbnails && members.length > 1 && (
        <ViewerStrip
          label="Result Set"
          current={current}
          entries={members.map((result, index) => ({
            key: `media:${result.id}`,
            media: result,
            label: `Show ${mediaTitle(result)} (${index + 1} of ${members.length})`,
            onClick: () => choose(result),
          }))}
        />
      )}
      {showThumbnails && versionEntries.length > 1 && (
        <ViewerStrip label="Versions" current={current} entries={versionEntries} />
      )}
      <ActionBarSurface dock aria-label="Generation Actions" data-viewer-actions radius="lg">
        {actions}
      </ActionBarSurface>
    </div>
  );
}
