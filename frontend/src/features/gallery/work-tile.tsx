import { useNavigate } from "@solidjs/router";
import { PencilLine, RotateCcw, X } from "lucide";
import { Show } from "solid-js";

import type { StoreJob } from "../../api/types.gen";
import { duration } from "../../lib/format";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { composerKind, fromJob } from "../composer/draft";
import { useNow } from "../queue/model";
import type { Box } from "./layout";
import { place } from "./tile";

/** One result of a job still in the queue: its partial preview or a blank, progress, and Stop or Retry. */
export function WorkTile(props: {
  job: StoreJob;
  index: number;
  box: Box;
  preview?: string;
  onStop: () => void;
  onRetry: () => void;
  onClear: () => void;
}) {
  const navigate = useNavigate();
  const now = useNow();
  const failed = () => props.job.status === "failed";
  const stopping = () => props.job.status === "cancelling";
  const label = () => {
    const { progress, queuePosition, retryAt, status } = props.job;
    if (status === "failed") {
      if (!retryAt) return "Failed";
      const left = Math.max(0, Math.round((retryAt - now()) / 1000));
      return left ? `Retrying in ${duration(left)}` : "Retrying…";
    }
    if (status === "cancelling") return "Stopping";
    if (status === "running")
      return progress >= 100 ? "Saving" : progress > 0 ? `${Math.round(progress)}%` : "Starting";
    return queuePosition ? `Waiting · ${queuePosition} in Line` : "Waiting";
  };
  // The status Radiance answered with, else a plain label; the full error is the tile's tooltip.
  const reason = () => {
    const status = props.job.error?.match(/HTTP (\d{3})/)?.[1];
    return status ? `Error ${status}` : "Run Failed";
  };
  return (
    <div
      data-job={props.job.id}
      class="absolute overflow-hidden rounded-tile bg-default"
      style={place(props.box)}
    >
      <Show when={props.preview}>
        {(src) => (
          <img src={src()} alt="" class="size-full scale-110 object-cover opacity-80 blur-md" />
        )}
      </Show>
      <div
        class={[
          "absolute inset-0 flex flex-col p-2 text-xs",
          failed() ? "items-center justify-center gap-2 text-center" : "justify-between",
        ]}
      >
        <div class="flex items-start justify-between gap-1">
          <span class="flex items-center gap-1.5 rounded-full bg-background/70 px-2 py-0.5 font-medium tabular-nums">
            <Show when={!failed()}>
              <Spinner class="size-3!" />
            </Show>
            {label()}
          </span>
          <Show when={!failed() && !stopping()}>
            <button
              type="button"
              aria-label="Stop"
              title="Stop"
              onClick={(e) => {
                e.stopPropagation();
                props.onStop();
              }}
              class="grid size-8 pointer-coarse:size-11 place-items-center rounded-full bg-background/70 hover:bg-background"
            >
              <Icon of={X} />
            </button>
          </Show>
        </div>
        <Show when={failed()} fallback={<p class="line-clamp-2 text-muted">{props.job.prompt}</p>}>
          <div class="w-full min-w-0 space-y-2">
            <p class="text-foreground" title={props.job.error}>
              {reason()}
            </p>
            <div class="flex flex-wrap justify-center gap-1.5">
              <Show when={props.job.retryable}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onRetry();
                  }}
                  class="button button--secondary button--sm max-md:w-11 max-md:px-0"
                >
                  <Icon of={RotateCcw} class="size-3.5" />
                  <span class="max-md:sr-only">Retry</span>
                </button>
              </Show>
              <Show when={composerKind(props.job.kind)}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    fromJob(props.job);
                    navigate("/create");
                  }}
                  class="button button--secondary button--sm max-md:w-11 max-md:px-0"
                >
                  <Icon of={PencilLine} class="size-3.5" />
                  <span class="max-md:sr-only">Edit</span>
                </button>
              </Show>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onClear();
                }}
                aria-label="Clear"
                title="Clear"
                class="button button--secondary button--sm button--icon-only"
              >
                <Icon of={X} class="size-3.5" />
              </button>
            </div>
          </div>
        </Show>
      </div>
      <Show when={!failed()}>
        <span
          class="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-brand transition-transform duration-300"
          style={{ transform: `scaleX(${props.job.progress / 100})` }}
        />
      </Show>
    </div>
  );
}
