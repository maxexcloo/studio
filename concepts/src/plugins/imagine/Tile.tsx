import type { CSSProperties } from "react";

import { Button, Icon, IconButton, Media } from "@/kit";

import { cancel, type Job, retry, type Run, snapshot } from "./jobs";

import styles from "./feed.module.css";

/** Partial previews arrive in steps, as Radiance's image partials do. */
const step = (progress: number) =>
  progress < 0.2 ? 0 : progress < 0.5 ? 1 : progress < 0.8 ? 2 : 3;

function status(job: Job) {
  if (job.status === "waiting") {
    const ahead = snapshot().queue.indexOf(job.id);
    return snapshot().paused ? "Paused" : ahead > 0 ? `Waiting · ${ahead} ahead` : "Up next";
  }
  if (job.status === "running") return `${Math.round(job.progress * 100)}%`;
  return undefined;
}

type TileProps = {
  job: Job;
  /** Fills its box instead of reserving the item's ratio, with compact controls (trays). */
  fill?: boolean;
  /** Full resolution, and video plays: for the one result in focus. */
  full?: boolean;
  label?: string;
  onPress?: () => void;
  selected?: boolean;
};

/**
 * One result in any state, in a box reserved from its final size: a tinted placeholder, then
 * partial previews sharpening, then the finished media. Work shows its progress and controls
 * where it will appear.
 */
export function Tile({ fill, full, job, label, onPress, selected }: TileProps) {
  const done = job.status === "done";
  const text = status(job);
  return (
    <div
      className={styles.tile}
      data-fill={fill || undefined}
      data-selected={selected || undefined}
      data-status={job.status}
      style={
        { "--progress": job.progress, "--ratio": job.item.width / job.item.height } as CSSProperties
      }
    >
      <button
        aria-label={label ?? (done ? job.item.title : `${job.item.title}, ${text ?? "failed"}`)}
        className={styles.press}
        disabled={!onPress}
        onClick={onPress}
        type="button"
      >
        {done ? (
          <Media active={full} item={job.item} quality={full ? "full" : "thumb"} />
        ) : (
          <span
            className={styles.partial}
            data-step={job.status === "running" ? step(job.progress) : 0}
          >
            <Media item={job.item} />
          </span>
        )}
      </button>
      {done && job.item.kind === "video" && <span className={styles.badge}>Video</span>}
      {done && job.upscale && <span className={styles.badge}>Upscale Queued</span>}
      {done && job.liked && (
        <span className={styles.liked}>
          <Icon name="heart" size="small" />
        </span>
      )}
      {(job.status === "waiting" || job.status === "running") && (
        <>
          <span className={styles.meter} />
          {!fill && (
            <>
              <span className={styles.status}>{text}</span>
              <span className={styles.corner}>
                <IconButton
                  icon="close"
                  label="Cancel"
                  onPress={() => cancel(job.id)}
                  tone="media"
                />
              </span>
            </>
          )}
        </>
      )}
      {job.status === "failed" && (
        <span className={styles.failed} role="alert">
          {fill ? (
            <IconButton
              icon="warning"
              label={`Retry: ${job.error}`}
              onPress={() => retry(job.id)}
              tone="media"
            />
          ) : (
            <>
              <span>{job.error}</span>
              <Button onPress={() => retry(job.id)}>Retry</Button>
            </>
          )}
        </span>
      )}
    </div>
  );
}

const VERBS = {
  animate: "Animated",
  create: "",
  edit: "Edit of",
  extend: "Extended",
  remix: "Remix of",
  vary: "Variations of",
};

/** One line naming what a run is and how it was made. */
export function caption(run: Run) {
  const parent = run.parent ? snapshot().jobs[run.parent]?.item.title : undefined;
  const origin = parent && run.action !== "create" ? `${VERBS[run.action]} ${parent} · ` : "";
  const refs = run.refs.length > 0 ? ` · ${run.refs.length} ref` : "";
  return `${origin}${run.settings.model} · ${run.settings.aspect}${refs}`;
}
