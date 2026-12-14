import { CircleAlert, Sparkles } from "lucide";
import { Errored, Loading, Show } from "solid-js";

import type { StoreJob } from "../../api/types.gen";
import { useChatTools } from "../../queries/chat";
import { modelName, useModels } from "../../queries/models";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Results, useJobs } from "./results";
import { toolOutcome, toolTitle } from "./tools";

/**
 * One tool call in a reply as one card: its name, the model and settings of the runs it queued
 * once, then all their results, or anything else it returned (an error, found media), in one grid.
 */
export function Tool(props: { name: string; result?: string }) {
  const tools = useChatTools();
  const models = useModels();
  const outcome = () => toolOutcome(props.result);
  const jobs = useJobs(() => outcome().jobs);
  const known = () => jobs().filter((j): j is StoreJob => !!j);
  const title = () =>
    (tools.isSuccess ? tools.data?.[props.name]?.title : undefined) ?? toolTitle(props.name);
  const state = () => {
    if (props.result === undefined) return "busy";
    if (outcome().error) return "failed";
    const all = known();
    if (all.length < outcome().jobs.length || all.some((j) => busy.has(j.status))) return "busy";
    return all.length && all.every((j) => j.status === "failed") ? "failed" : "done";
  };
  const detail = () =>
    outcome().error ??
    [
      ...new Set(
        known().map((j) => modelName(models.isSuccess ? models.data : undefined, j.model)),
      ),
    ].join(", ");
  const failed = () => state() === "failed";
  return (
    <div class="max-w-full min-w-0 space-y-2 rounded-lg border border-border bg-surface p-3">
      <div class="min-w-0 space-y-0.5">
        <p class="flex min-w-0 items-center gap-2 text-sm font-medium">
          <Show when={state() !== "busy"} fallback={<Spinner />}>
            <Icon
              of={failed() ? CircleAlert : Sparkles}
              class={["size-4 shrink-0", failed() ? "text-danger" : "text-muted"]}
            />
          </Show>
          <span class="shrink-0">{title()}</span>
          <Show when={detail()}>
            <span
              class={[
                "min-w-0 truncate font-normal",
                outcome().error ? "text-danger" : "text-muted",
              ]}
            >
              {detail()}
            </span>
          </Show>
        </p>
        <Show when={runInfo(known())}>
          {(info) => <p class="pl-6 text-xs text-muted">{info()}</p>}
        </Show>
      </div>
      <Show when={outcome().jobs.length || outcome().media.length}>
        <Errored fallback={null}>
          <Loading fallback={null}>
            <Results media={outcome().media} jobs={outcome().jobs} />
          </Loading>
        </Errored>
      </Show>
    </div>
  );
}

const busy = new Set(["queued", "running", "cancelling"]);

/** The call's settings, once: the first run's size, length and steps, and what all its runs make. */
function runInfo(jobs: StoreJob[]) {
  const s = jobs[0]?.requestSummary;
  if (!s) return "";
  const videos = jobs.filter((j) => j.kind === "video").length;
  const images = jobs
    .filter((j) => j.kind !== "video")
    .reduce((n, j) => n + (j.requestSummary?.count ?? 1), 0);
  return [
    s.size?.replace("x", "×") ?? s.aspectRatio,
    s.seconds && `${s.seconds} s`,
    s.steps && `${s.steps} Steps`,
    images && `${images} ${images === 1 ? "Image" : "Images"}`,
    videos && `${videos} ${videos === 1 ? "Video" : "Videos"}`,
  ]
    .filter(Boolean)
    .join(" · ");
}
