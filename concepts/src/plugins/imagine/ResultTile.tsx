import type { CSSProperties } from "react";

import { ACTIONS, actionProps, Button, Icon, IconButton, Media, Tile } from "@/kit";
import { ASPECT_RATIOS, cancelJob, retryJob, useQueue } from "@/media/jobs";

import type { Result } from "./results";
import { useSession } from "./session";

import styles from "./feed.module.css";

/** Partial previews arrive in steps, as Radiance's image partials do. */
const step = (progress: number) =>
  progress < 0.2 ? 0 : progress < 0.5 ? 1 : progress < 0.8 ? 2 : 3;

type ResultTileProps = {
  /** Fills its box instead of reserving the result's ratio, with compact controls (trays). */
  fill?: boolean;
  /** Full resolution, and video plays: for the one result in focus. */
  full?: boolean;
  onPress?: () => void;
  result: Result;
  selected?: boolean;
};

/**
 * One result in any state, in a box reserved from its final size: a tinted placeholder, then
 * partial previews sharpening, then the finished media. Work shows its progress and controls
 * where it will appear; a job's first slot carries them for the whole job.
 */
export function ResultTile({ fill, full, onPress, result, selected }: ResultTileProps) {
  const { line, paused } = useQueue();
  const { liked, upscales } = useSession();
  const { index, item, job, key } = result;
  const lead = index === 0;
  const working = job.status !== "done" && job.status !== "failed";
  const ahead = line.indexOf(job.id);
  const status =
    job.status === "queued"
      ? paused
        ? "Paused"
        : ahead > 0
          ? `Waiting · ${ahead} ahead`
          : "Up next"
      : job.status === "waiting"
        ? "Starting"
        : `${Math.round(job.progress * 100)}%`;
  const badge = upscales.has(key) ? "Upscale Queued" : item?.kind === "video" ? "Video" : null;

  return (
    <div
      className={styles.tile}
      data-fill={fill || undefined}
      data-status={job.status}
      style={
        {
          "--progress": job.progress,
          "--ratio": item ? item.width / item.height : ASPECT_RATIOS[job.aspect],
        } as CSSProperties
      }
    >
      {job.status === "done" && item ? (
        <Tile
          active={full}
          badge={
            liked.has(key) ? (
              <>
                <Icon name="heart" size="small" />
                {badge}
              </>
            ) : (
              badge
            )
          }
          isSelected={selected}
          item={item}
          label={full ? `${item.title}, open full screen` : undefined}
          onPress={onPress}
        />
      ) : (
        item && (
          <span className={styles.partial} data-step={working ? step(job.progress) : 0}>
            <Media item={item} />
          </span>
        )
      )}
      {working && <span className={styles.meter} />}
      {working && lead && !fill && (
        <>
          <span className={styles.status}>{status}</span>
          <span className={styles.corner}>
            <IconButton {...actionProps("cancel")} onPress={() => cancelJob(job.id)} tone="media" />
          </span>
        </>
      )}
      {/* Every slot of a failed run says so and retries the whole run; the first explains why. */}
      {job.status === "failed" && (
        <span className={styles.failed} role={lead ? "alert" : undefined}>
          {fill ? (
            <IconButton {...actionProps("retry")} onPress={() => retryJob(job.id)} tone="media" />
          ) : (
            <>
              <Icon name="warning" />
              {lead && <span>{job.error}</span>}
              <Button icon={ACTIONS.retry.icon} onPress={() => retryJob(job.id)}>
                {ACTIONS.retry.label}
              </Button>
            </>
          )}
        </span>
      )}
    </div>
  );
}
