import type { JSX } from "@solidjs/web";
import { Square } from "lucide";
import { Show } from "solid-js";

import type { StoreJob } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { usePreviews } from "../../queries/jobs";
import { Spinner } from "../../ui/empty";
import { GeneratingPreview } from "../../ui/generating-preview";
import { PILL, TileButton } from "../../ui/tile-corners";
import { failure } from "../activity/model";
import { ratio } from "../composer/profile";

const height = () => (desktop() ? 160 : 120);

/** How many result tiles a waiting or running run holds; one for a video or a run that ended. */
export const pendingCount = (x: StoreJob) =>
  x.kind === "video" || (x.status !== "queued" && x.status !== "running")
    ? 1
    : (x.requestSummary?.count ?? 1);

/** A result still to come per image a waiting or running run makes; one for a video or a run that ended. */
export const pendingOf = (x: StoreJob) => Array.from({ length: pendingCount(x) }, (_, i) => i);

/** A tile's place in the grid: the row's height at the tile's own shape, or a square in the small grid. */
export function Slot(props: { ratio: number; small?: boolean; children: JSX.Element }) {
  return (
    <div
      class={props.small ? "relative aspect-square" : "relative shrink-0"}
      style={
        props.small
          ? undefined
          : {
              width: `${Math.round(height() * props.ratio)}px`,
              height: `${height()}px`,
            }
      }
    >
      {props.children}
    </div>
  );
}

const statusLabel = (job: StoreJob) => {
  const { line, progress, retryAt, status, waiting } = job;
  if (status === "failed") return retryAt ? "Retrying…" : "Failed";
  if (status === "cancelled") return "Stopped";
  if (status === "cancelling") return "Stopping";
  if (status === "running")
    return progress >= 100
      ? "Finishing"
      : progress > 0
        ? `${Math.round(progress)}%`
        : waiting || "Starting…";
  return line ? `${waiting || "Waiting"} · ${line} in Line` : waiting || "Waiting";
};

/** One result still to come: its partial preview, status, top-right Stop control and progress; tapping it opens Activity. */
export function Pending(props: { job: StoreJob; index: number; onStop?: () => void }) {
  const previews = usePreviews(
    () => props.job.id,
    () => props.job.status === "running",
  );
  const failed = () => props.job.status === "failed";
  const active = () => props.job.status !== "failed" && props.job.status !== "cancelled";
  const stoppable = () => props.job.status === "queued" || props.job.status === "running";
  const preview = () => (props.job.status === "running" ? previews()[props.index] : undefined);
  return (
    <Slot ratio={ratio(props.job.requestSummary?.aspectRatio ?? "1:1")}>
      <div
        role="button"
        tabindex="0"
        data-job={props.job.status === "cancelled" ? undefined : props.job.id}
        aria-label={`${statusLabel(props.job)} · Show in Activity`}
        title="Show in Activity"
        // Out of view its sheen, glow and spinner rest: a run's tiles each animate, and every one
        // still in the thread restyled on each frame of a scroll.
        class="absolute inset-0 cursor-pointer overflow-hidden rounded-tile bg-default text-left text-xs outline-none [content-visibility:auto] focus-visible:status-focused-field"
      >
        <Show when={active()}>
          {/* The status holds the spinner. */}
          <GeneratingPreview src={preview()} progress={props.job.progress} showSpinner={false} />
        </Show>
        <div class="absolute inset-x-(--tile-inset) top-(--tile-inset) flex items-center justify-between gap-1">
          <span class={`${PILL} min-w-0`}>
            <Show when={active()}>
              <Spinner />
            </Show>
            <span class={["truncate", { "text-danger": failed() }]}>{statusLabel(props.job)}</span>
          </span>
          <Show when={props.onStop && stoppable()}>
            <TileButton
              label="Stop"
              icon={Square}
              on="text-on-media"
              onClick={() => props.onStop?.()}
            />
          </Show>
        </div>
        <p
          class={[
            "absolute inset-x-(--tile-inset) bottom-(--tile-inset) break-words",
            failed() ? "line-clamp-3 text-foreground" : "line-clamp-2 text-muted",
          ]}
        >
          {failed() ? failure(props.job) : props.job.title}
        </p>
      </div>
    </Slot>
  );
}
