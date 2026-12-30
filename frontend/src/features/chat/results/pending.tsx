import { Square } from "lucide";
import { Show } from "solid-js";

import type { StoreJob } from "../../../api/types.gen";
import { usePreviews } from "../../../queries/jobs/jobs";
import { Spinner } from "../../../ui/marks/empty";
import { GeneratingPreview } from "../../../ui/media/generating-preview";
import { PILL, TileButton } from "../../../ui/media/tile-corners";
import { usePaused } from "./run-controls";

/** How many result tiles a waiting or running run holds; one for a video or a run that ended. */
export const pendingCount = (x: StoreJob) =>
  x.kind === "video" || (x.status !== "queued" && x.status !== "running")
    ? 1
    : (x.requestSummary?.count ?? 1);

const statusLabel = (job: StoreJob, paused: boolean) => {
  if (paused) return "Paused";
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

/** One result still to come, filling its place in the card: its partial preview, status, top-right Stop control and progress; tapping it opens Activity. */
export function Pending(props: { job: StoreJob; index: number; onStop?: () => void }) {
  const previews = usePreviews(
    () => props.job.id,
    () => props.job.status === "running",
  );
  const paused = usePaused(() => props.job);
  const label = () => statusLabel(props.job, paused());
  const failed = () => props.job.status === "failed";
  const active = () => props.job.status !== "failed" && props.job.status !== "cancelled";
  const stoppable = () => props.job.status === "queued" || props.job.status === "running";
  const preview = () => (props.job.status === "running" ? previews()[props.index] : undefined);
  return (
    <div
      role="button"
      tabindex="0"
      data-job={props.job.status === "cancelled" ? undefined : props.job.id}
      aria-label={`${label()} · Show in Activity`}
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
          <Show when={active() && !paused()}>
            <Spinner />
          </Show>
          <span class={["truncate", { "text-danger": failed() }]}>{label()}</span>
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
        {failed() ? props.job.error : props.job.title}
      </p>
    </div>
  );
}
