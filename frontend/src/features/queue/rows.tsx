import { useNavigate } from "@solidjs/router";
import { ChevronDown, CircleAlert, Ellipsis, Film, Image, RotateCw, X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { StoreJob } from "../../api/types.gen";
import { duration } from "../../lib/format";
import { useCancel, usePauseGroup, usePreviews, useRetry } from "../../queries/jobs";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { Progress } from "../../ui/progress";
import { composerKind, fromJob } from "../composer/draft";
import { Grip, type Drag } from "./drag";
import { jobTitle, timeLeft, useNow } from "./model";
import { Sent } from "./sent";

/** Shared context for rows: which runs are paused, places in line and moving one. */
export type RowContext = {
  held: number[];
  line: Map<number, number>;
  shift: (id: number, by: -1 | 1) => void;
  close: () => void;
};

/** Where a job came from, for its detail line. */
export const origin = (job: StoreJob) =>
  job.origin === "dream" ? `Dream · ${job.originDetail}` : job.origin === "chat" ? "Chat" : "";

const LEAD = "grid size-10 shrink-0 place-items-center overflow-hidden rounded-sm";
/** A row's leading square: the live preview, the place in line or the failure mark. */
function Lead(props: { job: StoreJob; place?: number }) {
  const previews = usePreviews(() => props.job.id);
  return (
    <Show
      when={props.job.status !== "failed"}
      fallback={
        <span class={[LEAD, "bg-danger/10 text-danger"]}>
          <Icon of={CircleAlert} class="size-5" />
        </span>
      }
    >
      <span class={[LEAD, "bg-default text-sm text-muted tabular-nums"]}>
        <Show
          when={props.job.status === "queued" ? undefined : previews()[0]}
          fallback={
            <Show
              when={props.place}
              fallback={<Icon of={props.job.kind === "video" ? Film : Image} class="size-5" />}
            >
              {props.place}
            </Show>
          }
        >
          {(url) => <img src={url()} alt="Output 1 So Far" class="size-full object-cover" />}
        </Show>
      </span>
    </Show>
  );
}

/**
 * One job: a lead, its title, one detail line (model, why it waits, origin), then its progress or
 * its failure, clamped until the row opens to the full error and what was sent.
 */
export function JobRow(props: { job: StoreJob; ctx: RowContext; nested?: boolean; drag?: Drag }) {
  const [open, setOpen] = createSignal(false);
  const now = useNow();
  const models = useModels();
  const previews = usePreviews(() => props.job.id);
  const cancel = useCancel(),
    retry = useRetry(),
    pause = usePauseGroup();
  const navigate = useNavigate();
  const job = () => props.job;
  const held = () => props.ctx.held.includes(job().groupId);
  const queued = () => job().status === "queued";
  const live = () => job().status === "running" || job().status === "cancelling";
  const failed = () => job().status === "failed";
  const place = () => (queued() ? props.ctx.line.get(job().id) : undefined);
  const model = () => models.data?.find((m) => m.id === job().model);
  const steps = () => job().requestSummary?.steps ?? model()?.capabilities.defaultSteps ?? 20;
  const retryIn = () => Math.max(0, Math.round(((job().retryAt ?? 0) - now()) / 1000));
  // The section names the state, and a run's heading its origin.
  const meta = () =>
    [
      modelName(models.data, job().model),
      queued() && (job().waiting || (model()?.state === "loading" && "Loading Model")),
      queued() && held() && "Paused",
      failed() && job().retryAt && (retryIn() ? `Retrying in ${duration(retryIn())}` : "Retrying…"),
      !props.nested && origin(job()),
    ]
      .filter(Boolean)
      .join(" · ");
  const edit = () => {
    fromJob(job());
    props.ctx.close();
    navigate("/create");
  };
  const editItem = (): MenuItem[] =>
    composerKind(job().kind) ? [{ label: "Edit in Composer", onSelect: edit }] : [];
  // Rows come as a getter, so a change rebuilds the rows rather than the menu, which stays open.
  const menu = (items: () => MenuItem[]) => (
    <Menu
      label="Job Actions"
      trigger={(p) => (
        <Button {...p} variant="ghost" size="sm" label="Job Actions">
          <Icon of={Ellipsis} />
        </Button>
      )}
      items={items()}
    />
  );

  return (
    <li
      data-queue-job={props.job.id}
      class={props.nested ? "py-2 pl-4" : "py-3"}
      {...props.drag?.li}
    >
      <div class="flex items-center gap-3">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open() ? "true" : "false"}
          aria-label={[jobTitle(job()), place() && `#${place()} in Line`, "Details"]
            .filter(Boolean)
            .join(", ")}
          class="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <Lead job={job()} place={place()} />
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
        <div class="flex shrink-0 items-center">
          <Show when={live()}>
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
          <Show when={queued()}>
            <Show when={props.drag}>{(drag) => <Grip drag={drag()} />}</Show>
            {menu(() => [
              {
                label: "Move Earlier",
                disabled: place() === 1,
                onSelect: () => props.ctx.shift(job().id, -1),
              },
              { label: "Move Later", onSelect: () => props.ctx.shift(job().id, 1) },
              {
                label: held() ? "Resume Run" : "Pause Run",
                onSelect: () => pause.mutate({ group: job().groupId, paused: !held() }),
              },
              ...editItem(),
              {
                label: "Cancel",
                danger: true,
                divider: true,
                onSelect: () => cancel.mutate(job().id),
              },
            ])}
          </Show>
          <Show when={failed()}>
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
            {menu(() => [
              ...editItem(),
              {
                label: "Clear",
                divider: editItem().length > 0,
                onSelect: () => cancel.mutate(job().id),
              },
            ])}
          </Show>
        </div>
      </div>
      <div class="mt-2 space-y-1.5 pl-13 empty:hidden">
        <Show when={live()}>
          <Progress value={Math.round(job().progress)} label="Progress" />
          <p class="flex justify-between gap-2 text-xs text-muted tabular-nums">
            <span>
              Step {Math.max(1, Math.round((job().progress / 100) * steps()))} of {steps()}
            </span>
            <span>{timeLeft(job(), now()) ?? "Starting…"}</span>
          </p>
          <Show when={Object.keys(previews()).length > 1}>
            <div class="flex gap-1.5">
              {/* By place, so a new partial swaps the image's source rather than remounting it. */}
              <For each={Object.entries(previews())} keyed={false}>
                {(entry) => (
                  <img
                    src={entry()[1]}
                    alt={`Output ${Number(entry()[0]) + 1} So Far`}
                    class="size-10 rounded-sm object-cover"
                  />
                )}
              </For>
            </div>
          </Show>
        </Show>
        <Show when={failed()}>
          <p class={["text-xs text-danger select-text", { "line-clamp-2": !open() }]}>
            {job().error ?? "The run failed."}
          </p>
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
