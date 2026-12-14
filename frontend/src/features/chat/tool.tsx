import type { JSX } from "@solidjs/web";
import { CircleAlert, Sparkles } from "lucide";
import { Errored, For, Loading, Show } from "solid-js";

import type { StoreJob } from "../../api/types.gen";
import { useChatTools } from "../../queries/chat";
import { modelName, useModels } from "../../queries/models";
import { useWorkDefaults } from "../../queries/settings";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Results, useJob } from "./results";
import { toolOutcome, toolTitle } from "./tools";

/**
 * One tool call in a reply: each run it queued as its own card, with its model, settings and
 * results; anything else it returned (an error, found media) in one card for the call.
 */
export function Tool(props: { chat: string; name: string; result?: string }) {
  const tools = useChatTools();
  const outcome = () => toolOutcome(props.result);
  const title = () =>
    (tools.isSuccess ? tools.data?.[props.name]?.title : undefined) ?? toolTitle(props.name);
  return (
    <>
      <Show when={!outcome().jobs.length}>
        <Card
          title={title()}
          state={props.result === undefined ? "busy" : outcome().error ? "failed" : "done"}
          detail={outcome().error}
          danger
        >
          <Show when={outcome().media.length}>
            <Rows chat={props.chat} media={outcome().media} jobs={[]} />
          </Show>
        </Card>
      </Show>
      <For each={outcome().jobs}>
        {(id) => <JobCard chat={props.chat} tool={props.name} title={title()} id={id} />}
      </For>
    </>
  );
}

/** One queued run: its model and why it was chosen, its key settings, why it waits, then its results. */
function JobCard(props: { chat: string; tool: string; title: string; id: number }) {
  const job = useJob(() => props.id);
  const models = useModels();
  const work = useWorkDefaults();
  const state = () => {
    const status = job()?.status;
    return status === "failed"
      ? "failed"
      : status === "done" || status === "cancelled"
        ? "done"
        : "busy";
  };
  return (
    <Card
      title={props.title}
      state={state()}
      detail={job() && modelName(models.isSuccess ? models.data : undefined, job()!.model)}
      info={job() && runInfo(job()!, chosenBy(props.tool, job()!, work.data))}
    >
      <Rows chat={props.chat} media={[]} jobs={[props.id]} />
    </Card>
  );
}

/** Why Chat ran on a model: Chat's assistant never names one, so a run takes the default for its kind. */
function chosenBy(
  tool: string,
  job: StoreJob,
  work: { editModel: string; imageModel: string; videoModel: string } | undefined,
) {
  if (!work) return undefined;
  const defaults: [string, string][] = [
    ["Default Video Model", work.videoModel],
    ["Default Image Model", work.imageModel],
  ];
  if (tool === "edit_image") defaults.unshift(["Default Edit Model", work.editModel]);
  return defaults.find(([, model]) => model === job.model)?.[0];
}

/** A run's line under its model: why the model, its size, steps and count, and why it waits. */
function runInfo(job: StoreJob, why: string | undefined) {
  const s = job.requestSummary ?? {};
  const count = job.kind === "video" ? 0 : (s.count ?? 0);
  return [
    why,
    s.size?.replace("x", "×") ?? s.aspectRatio,
    s.seconds && `${s.seconds} s`,
    s.steps && `${s.steps} Steps`,
    count > 1 ? `${count} Images` : count === 1 && "1 Image",
    job.status === "queued" || job.status === "running" ? job.waiting : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

function Card(props: {
  title: string;
  state: "busy" | "done" | "failed";
  detail?: string;
  danger?: boolean;
  info?: string;
  children: JSX.Element;
}) {
  const failed = () => props.state === "failed";
  return (
    <div class="w-fit max-w-full min-w-0 space-y-2 rounded-lg border border-border bg-surface p-3">
      <div class="min-w-0 space-y-0.5">
        <p class="flex min-w-0 items-center gap-2 text-sm font-medium">
          <Show when={props.state !== "busy"} fallback={<Spinner />}>
            <Icon
              of={failed() ? CircleAlert : Sparkles}
              class={["size-4 shrink-0", failed() ? "text-danger" : "text-muted"]}
            />
          </Show>
          <span class="shrink-0">{props.title}</span>
          <Show when={props.detail}>
            <span
              class={["min-w-0 truncate font-normal", props.danger ? "text-danger" : "text-muted"]}
            >
              {props.detail}
            </span>
          </Show>
        </p>
        <Show when={props.info}>
          <p class="pl-6 text-xs text-muted">{props.info}</p>
        </Show>
      </div>
      {props.children}
    </div>
  );
}

const Rows = (props: {
  chat: string;
  media: Parameters<typeof Results>[0]["media"];
  jobs: number[];
}) => (
  <Errored fallback={null}>
    <Loading fallback={null}>
      <Results chat={props.chat} media={props.media} jobs={props.jobs} />
    </Loading>
  </Errored>
);
