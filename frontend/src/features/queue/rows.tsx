import { useNavigate } from "@solidjs/router";
import { ChevronDown, CircleAlert, Ellipsis, PencilLine, RotateCw, X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { StoreJob } from "../../api/types.gen";
import { duration } from "../../lib/format";
import { useCancel, usePauseGroup, usePreviews, useRetry } from "../../queries/jobs";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Progress } from "../../ui/progress";
import { composerKind, fromJob } from "../composer/draft";
import { Grip, type Drag } from "./drag";
import { jobTitle, timeLeft, useNow } from "./model";
import { Sent } from "./sent";

const STATUS: Record<string, string> = {
  running: "Generating",
  queued: "Waiting",
  failed: "Failed",
  cancelling: "Stopping",
};

/** Shared context for rows: which runs are paused. */
export type RowContext = {
  held: number[];
  line: Map<number, number>;
  shift: (id: number, by: -1 | 1) => void;
  close: () => void;
};

/** One job: title, status line, live progress or failure, and its actions; expands to what was sent. */
export function JobRow(props: { job: StoreJob; ctx: RowContext; nested?: boolean; drag?: Drag }) {
  const [open, setOpen] = createSignal(false);
  const now = useNow();
  const models = useModels();
  const previews = usePreviews();
  const cancel = useCancel(),
    retry = useRetry(),
    pause = usePauseGroup();
  const navigate = useNavigate();
  const job = () => props.job;
  const held = () => props.ctx.held.includes(job().groupId);
  const steps = () =>
    job().requestSummary?.steps ??
    models.data?.find((m) => m.id === job().model)?.capabilities.defaultSteps ??
    20;
  const retryIn = () => Math.max(0, Math.round(((job().retryAt ?? 0) - now()) / 1000));
  const meta = () =>
    [
      held() && job().status === "queued" ? "Paused" : (STATUS[job().status] ?? job().status),
      modelName(models.data, job().model),
      job().waiting ||
        (job().status === "queued" &&
          (models.data?.find((m) => m.id === job().model)?.state === "loading"
            ? "Loading Model"
            : `#${props.ctx.line.get(job().id)} in Line`)),
      job().origin === "dream"
        ? `Dream · ${job().originDetail}`
        : job().origin === "chat"
          ? "From Chat"
          : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const edit = () => {
    fromJob(job());
    props.ctx.close();
    navigate("/create");
  };

  return (
    <li
      data-queue-job={props.job.id}
      class={["py-3", { "pl-4": props.nested }]}
      {...props.drag?.li}
    >
      <div class="flex items-start gap-3">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open() ? "true" : "false"}
          aria-label={`${jobTitle(job())}, Details`}
          class="flex min-w-0 flex-1 items-start gap-3 text-left"
        >
          <Show
            when={job().status === "failed"}
            fallback={
              <span class="mt-0.5 size-10 shrink-0 overflow-hidden rounded-sm bg-default">
                <Show when={job().status === "running" && previews(job().id)[0]}>
                  {(url) => (
                    <img src={url()} alt="Output 1 So Far" class="size-full object-cover" />
                  )}
                </Show>
              </span>
            }
          >
            <span class="mt-0.5 grid size-10 shrink-0 place-items-center rounded-sm bg-danger/10 text-danger">
              <Icon of={CircleAlert} class="size-5" />
            </span>
          </Show>
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-1 text-sm">
              <span class="truncate">{jobTitle(job())}</span>
              <Icon
                of={ChevronDown}
                class={[
                  "size-3.5 shrink-0 text-muted transition-transform duration-(--duration-fast)",
                  { "rotate-180": open() },
                ]}
              />
            </span>
            <span class="block truncate text-xs text-muted">{meta()}</span>
          </span>
        </button>
        <div class="-my-1 flex shrink-0 items-center">
          <Show when={job().status === "failed"}>
            <Show when={composerKind(job().kind)}>
              <Button size="sm" variant="ghost" label="Edit in Composer" onClick={edit}>
                <Icon of={PencilLine} />
              </Button>
            </Show>
            <Show when={job().retryable}>
              <Button
                size="sm"
                variant="ghost"
                label="Retry"
                onClick={() => retry.mutate(job().id)}
              >
                <Icon of={RotateCw} />
              </Button>
            </Show>
            <Button size="sm" variant="ghost" label="Clear" onClick={() => cancel.mutate(job().id)}>
              <Icon of={X} />
            </Button>
          </Show>
          <Show when={job().status === "running" || job().status === "cancelling"}>
            <Button
              size="sm"
              variant="ghost"
              label={job().status === "cancelling" ? "Stopping" : "Stop"}
              disabled={job().status === "cancelling"}
              onClick={() => cancel.mutate(job().id)}
            >
              <Icon of={X} />
            </Button>
          </Show>
          <Show when={job().status === "queued"}>
            <Show when={props.drag}>{(drag) => <Grip drag={drag()} />}</Show>
            <Menu
              label="Job Actions"
              trigger={(p) => (
                <Button {...p} variant="ghost" size="sm" label="Job Actions">
                  <Icon of={Ellipsis} />
                </Button>
              )}
              items={[
                {
                  label: "Move Earlier",
                  disabled: props.ctx.line.get(job().id) === 1,
                  onSelect: () => props.ctx.shift(job().id, -1),
                },
                {
                  label: "Move Later",
                  onSelect: () => props.ctx.shift(job().id, 1),
                },
                {
                  label: held() ? "Resume Run" : "Pause Run",
                  onSelect: () => pause.mutate({ group: job().groupId, paused: !held() }),
                },
                ...(composerKind(job().kind)
                  ? [{ label: "Edit in Composer", onSelect: edit }]
                  : []),
                {
                  label: "Cancel",
                  danger: true,
                  divider: true,
                  onSelect: () => cancel.mutate(job().id),
                },
              ]}
            />
          </Show>
        </div>
      </div>
      <div class="mt-2 pl-13 empty:hidden">
        <Show when={job().status === "running" || job().status === "cancelling"}>
          <Progress value={Math.round(job().progress)} label="Progress" />
          <p class="mt-1.5 flex justify-between gap-2 text-xs text-muted tabular-nums">
            <span>
              Step {Math.max(1, Math.round((job().progress / 100) * steps()))} of {steps()}
            </span>
            <span>{timeLeft(job(), now()) ?? "Starting…"}</span>
          </p>
          <Show when={Object.keys(previews(job().id)).length > 1}>
            <div class="mt-2 flex gap-1.5">
              <For each={Object.entries(previews(job().id))}>
                {([i, url]) => (
                  <img
                    src={url}
                    alt={`Output ${Number(i) + 1} So Far`}
                    class="size-10 rounded-sm object-cover"
                  />
                )}
              </For>
            </div>
          </Show>
        </Show>
        <Show when={job().status === "failed"}>
          <p class="text-xs text-danger">{job().error ?? "The run failed."}</p>
          <Show when={job().retryAt}>
            <p class="text-xs text-muted tabular-nums">
              {retryIn() ? `Retrying in ${duration(retryIn())}` : "Retrying…"}
            </p>
          </Show>
        </Show>
        <Show when={job().fallback}>
          <p class="text-xs text-muted">{job().fallback}</p>
        </Show>
        <Show when={open()}>
          <Sent job={job()} />
        </Show>
      </div>
    </li>
  );
}
