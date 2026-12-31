import { useNavigate } from "@solidjs/router";
import {
  ArrowUpRight,
  AudioLines,
  CircleAlert,
  Film,
  Image,
  Pause,
  Play,
  Repeat2,
  RotateCw,
  Square,
  X,
} from "lucide";
import { createMemo, For, Show } from "solid-js";

import type { HttpapiModelEntry, StoreHeldModel, StoreJob } from "../../api/types.gen";
import { desktop } from "../../lib/screen/viewport";
import { duration, elapsed } from "../../lib/values/format";
import {
  useCancel,
  usePauseGroup,
  usePreviews,
  useRetry,
  useRetrySmaller,
  useRunLocally,
} from "../../queries/jobs/jobs";
import { makes, useModelName, useModels, useModelTimes } from "../../queries/models/models";
import { Button } from "../../ui/buttons/button";
import { Icon } from "../../ui/marks/icon";
import { Progress } from "../../ui/marks/progress";
import { GeneratingPreview } from "../../ui/media/generating-preview";
import { type MenuItem } from "../../ui/menus/menu";
import { group, menuSection } from "../../ui/menus/menu-items";
import { toast } from "../../ui/notices/toast";
import { RecordRow } from "../../ui/rows/group";
import { Grip, moveItems, type Drag, type MoveActions } from "../../ui/rows/reorder";
import { fromJob } from "../composer/draft/draft";
import { originDetailOf } from "../items/facts/origins";
import { ABOUT } from "../items/menus/about";
import { composerKind } from "../models/profile";
import { useOriginThread } from "../viewer/details/origin";
import { JobPromptHistory } from "../viewer/details/prompt-history";
import { pauseRun } from "./about";
import {
  heading,
  isDreamHeld,
  jobTitle,
  runJobTitle,
  runState,
  runTime,
  slow,
  timeLeft,
  useNow,
  type Entry,
} from "./model";
import { Sent } from "./sent";
import { speedLabel, useSpeedItem } from "./speed";

/** Shared context for rows: which runs are paused and which models are held in one, places in line and wait estimates. */
export type RowContext = {
  held: number[];
  heldModels: StoreHeldModel[];
  /** An administrator paused Dream for every account. */
  dreamHeld: boolean;
  line: Map<number, number>;
  wait: Map<number, number>;
  paused: boolean;
  close: () => void;
  /** Which rows are open, kept by the panel so a row its group remounts stays open. */
  open: (id: number) => boolean;
  toggle: (id: number) => void;
  /** Which sections, headings and runs are folded, by key, and folding or unfolding one. */
  folded: (key: string) => boolean;
  fold: (key: string) => void;
};

const LEAD = "grid size-10 shrink-0 place-items-center overflow-hidden rounded-sm";
/** Whether a job is running, stopping included, as only such a job has previews. */
const isLive = (job: StoreJob) => job.status === "running" || job.status === "cancelling";
/** A row's leading square: the live preview, the place in line or the failure mark. */
function Lead(props: { job: StoreJob; place?: number }) {
  const previews = usePreviews(
    () => props.job.id,
    () => isLive(props.job),
  );
  return (
    <Show
      when={props.job.status !== "failed"}
      fallback={
        <span class={[LEAD, "bg-danger/10 text-danger"]}>
          <Icon of={CircleAlert} class="size-5" />
        </span>
      }
    >
      <span
        class={[
          "grid w-10 shrink-0 place-items-center overflow-hidden text-sm text-muted tabular-nums",
          !props.place && "relative h-10 rounded-sm bg-default",
        ]}
      >
        <Show
          when={
            props.job.status === "running" || (props.job.status === "cancelling" && previews()[0])
          }
          fallback={
            <Show
              when={props.place}
              fallback={
                <Icon
                  of={
                    props.job.kind === "video"
                      ? Film
                      : props.job.kind === "audio"
                        ? AudioLines
                        : Image
                  }
                  class="size-5"
                />
              }
            >
              {props.place}
            </Show>
          }
        >
          <GeneratingPreview src={previews()[0]} />
        </Show>
      </span>
    </Show>
  );
}

/** Every row's one control before its `⋯` (Stop, Retry or the grip) stands in one column. */
export const CONTROL = "-mr-2 flex shrink-0 items-center max-md:-ml-2";

/** Why a waiting job waits: the server's reason, or its model loading. */
export const waitReason = (job: StoreJob, models?: HttpapiModelEntry[]) =>
  job.status === "queued"
    ? job.waiting ||
      (models?.find((m) => m.id === job.model)?.state === "loading" ? "Loading Model" : "")
    : "";

/**
 * One job as a record row: a lead, its title, one detail line (its model, how far it is or why it
 * waits, who asked), when it starts, one control and its menu; beneath, its progress or a plain
 * failure, and once opened the whole line and what was sent. In a run it is titled by what tells it
 * from the run's other jobs and says only what the run's heading doesn't, so most that wait take
 * one line.
 */
export function JobRow(props: {
  job: StoreJob;
  ctx: RowContext;
  run?: Entry;
  /** Whether the run's jobs share GPUs in different ways, so each says its own. */
  mixed?: boolean;
  /** The reason to wait its run's heading gives for every job. */
  said?: string;
  drag?: Drag;
  move?: MoveActions;
}) {
  const models = useModels(),
    named = useModelName();
  const live = () => isLive(props.job);
  const previews = usePreviews(() => props.job.id, live);
  const cancel = useCancel(),
    retry = useRetry(),
    pause = usePauseGroup(),
    speed = useSpeedItem(),
    runLocally = useRunLocally(),
    smaller = useRetrySmaller();
  const times = useModelTimes();
  const typical = () => times.data?.[job().model];
  const navigate = useNavigate();
  const job = () => props.job;
  const held = () => props.ctx.held.includes(job().groupId);
  // Its model is held in this run, which the run's heading says why, or Dream is for everyone.
  const stuck = () =>
    isDreamHeld(job(), props.ctx.dreamHeld) ||
    props.ctx.heldModels.some((h) => h.group === job().groupId && h.model === job().model);
  const queued = () => job().status === "queued";
  const failed = () => job().status === "failed";
  const now = useNow(() => live() || (failed() && !!job().retryAt));
  const open = () => props.ctx.open(job().id);
  // A failed cloud video may be made again on a local video model, which Studio picks.
  const localVideo = () =>
    failed() &&
    job().retryable &&
    job().provider === "cloud" &&
    job().kind === "video" &&
    models.data?.some((m) => makes(m, "video"));
  const shrinks = () =>
    failed() && job().retryable && job().requestSummary?.size && job().errorCode === "memory";
  const place = () => (queued() ? props.ctx.line.get(job().id) : undefined);
  const model = () => models.data?.find((m) => m.id === job().model);
  const name = () => named(job().model);
  const steps = () => job().requestSummary?.steps ?? model()?.capabilities.defaultSteps ?? 20;
  const loading = () => model()?.state === "loading";
  const retryIn = () => Math.max(0, Math.round(((job().retryAt ?? 0) - now()) / 1000));
  const title = () => (props.run ? runJobTitle(props.run, job(), name()) : jobTitle(job()));
  const reason = () => {
    const why = waitReason(job(), models.data);
    return why !== props.said && why;
  };
  const canStart = () => queued() && !held() && !stuck() && !props.ctx.paused;
  const waitIn = () => {
    if (!canStart()) return undefined;
    const secs = props.ctx.wait.get(job().id);
    return secs && secs > 0 ? `~${duration(secs)}` : undefined;
  };
  const usual = () =>
    canStart() &&
    (open() || (desktop() && !props.run)) &&
    typical() &&
    `Usually ${elapsed(typical()!)}`;
  // A job of its own says who asked for it, where a run's row says so above. Dream sits under its own bucket heading.
  const from = () => [job().origin === "dream" ? "" : heading(job()), originDetailOf(job())];
  const originThread = useOriginThread();
  // It opens where it was made, as a run's heading does, from a line of its own.
  const thread = () => {
    const t = props.run ? undefined : originThread(job());
    return t?.href.startsWith("/") ? t : undefined;
  };
  const asker = () => (props.run ? [] : from());
  const line = (parts: (string | number | false | undefined)[]) =>
    parts.filter(Boolean).join(" · ");
  const gpuMode = () => speedLabel(job(), !!model()?.twoWays);
  const slowly = () => job().status === "running" && slow(job(), now(), typical());
  // A closed row on a phone has room for Slow alone, which says it has been long; opened, it has the rest.
  const tight = () => slowly() && !desktop() && !open();
  const progress = () =>
    line([
      job().status === "cancelling"
        ? "Stopping"
        : job().waiting && (job().progress <= 0 || job().waiting === "Waiting for Storage")
          ? job().waiting
          : runState(
              job().progress,
              steps(),
              timeLeft(job(), now(), typical()),
              loading(),
              tight() ? undefined : runTime(job(), now()),
              job().phase,
            ),
      slowly() && "Slow",
    ]);
  const switched = () => !!props.run && !props.run.comparison && job().model !== props.run.model;
  // A run names its model in its heading, or in each row's title where it compares models, so only
  // a job that switched names its own. The model leads, so what follows never cuts it off.
  const meta = createMemo(() =>
    line([
      (!props.run || switched() || open()) && name(),
      live() && progress(),
      reason(),
      (!props.run || props.mixed) && gpuMode(),
      queued() && !props.run && (held() || stuck()) && "Paused",
      failed() && job().retryAt && (retryIn() ? `Retrying in ${duration(retryIn())}` : "Retrying…"),
      job().fallback,
      usual(),
      ...(tight() ? [] : asker()),
    ]),
  );
  const compact = () => !!props.run && queued() && !meta();
  const edit = () =>
    void fromJob(job()).then(
      () => {
        props.ctx.close();
        navigate("/create");
      },
      () => toast.error("Couldn't open the job in the composer."),
    );
  const editItem = (): MenuItem[] => [
    ...(thread()
      ? [
          {
            label: thread()!.label,
            icon: <Icon of={ArrowUpRight} />,
            onSelect: () => {
              props.ctx.close();
              navigate(thread()!.href);
            },
          },
        ]
      : []),
    ...(composerKind(job().kind)
      ? [
          {
            label: "Recreate in Composer",
            description: ABOUT.toComposer,
            icon: <Icon of={Repeat2} />,
            onSelect: edit,
          },
        ]
      : []),
  ];
  const menu = (): MenuItem[] =>
    queued()
      ? [
          ...editItem(),
          ...(editItem().length ? group(moveItems(props.move)) : moveItems(props.move)),
          ...group(
            menuSection([
              // A run's Speed is in its heading's menu.
              ...(props.run ? [] : speed([job()])),
              {
                // A job of its own is no run.
                label: `${held() ? "Resume" : "Pause"}${props.run ? " Run" : ""}`,
                slot: `Pause${props.run ? " Run" : ""}`,
                description: pauseRun(held()),
                icon: <Icon of={held() ? Play : Pause} class="fill-current" />,
                onSelect: () => pause.mutate({ group: job().groupId, paused: !held() }),
              },
            ]),
          ),
          {
            label: "Stop",
            icon: <Icon of={Square} class="fill-current" />,
            danger: true,
            divider: true,
            onSelect: () => cancel.mutate(job().id),
          },
        ]
      : failed()
        ? [
            ...editItem(),
            {
              label: "Clear",
              icon: <Icon of={X} />,
              divider: editItem().length > 0,
              onSelect: () => cancel.mutate(job().id),
            },
          ]
        : [
            ...editItem(),
            {
              label: "Stop",
              icon: <Icon of={Square} class="fill-current" />,
              danger: true,
              divider: editItem().length > 0,
              disabled: job().status === "cancelling",
              onSelect: () => cancel.mutate(job().id),
            },
          ];
  const trailing = () => (
    <>
      <Show when={waitIn()}>
        {(wait) => (
          <span class="shrink-0 text-xs text-muted tabular-nums" title={`Starts in ${wait()}`}>
            <span class="sr-only">Starts in </span>
            {wait()}
          </span>
        )}
      </Show>
      <div class={[CONTROL, "empty:hidden"]}>
        <Show when={queued() && props.drag}>{(drag) => <Grip drag={drag()} />}</Show>
        <Show when={failed() && job().retryable}>
          <Button size="sm" variant="ghost" label="Retry" onClick={() => retry.mutate(job().id)}>
            <Icon of={RotateCw} />
          </Button>
        </Show>
        <Show when={live()}>
          <Button
            size="sm"
            variant="ghost"
            label={job().status === "cancelling" ? "Stopping" : "Stop"}
            disabled={job().status === "cancelling"}
            onClick={() => cancel.mutate(job().id)}
          >
            <Icon of={Square} />
          </Button>
        </Show>
      </div>
    </>
  );

  return (
    <div
      data-activity-job={props.job.id}
      // Rows out of view skip style and layout, so a long queue closes, and fills in, as lightly as a short one.
      style={{
        "content-visibility": "auto",
        "contain-intrinsic-size": `auto ${compact() ? 2.5 : 3.5}rem`,
      }}
      data-order={props.drag?.at()}
    >
      <RecordRow
        name={title()}
        meta={
          <>
            <span class={["block empty:hidden", !open() && "truncate"]}>{meta()}</span>
            <Show when={failed()}>
              <span class="block text-danger">{job().error}</span>
            </Show>
            <Show when={place()}>{(n) => <span class="sr-only">, #{n()} in Line</span>}</Show>
          </>
        }
        lead={
          // The title leads the row's name; its place in line follows the detail line.
          <span aria-hidden="true" class="contents">
            <Lead job={job()} place={place()} />
          </span>
        }
        expanded={open()}
        compact={compact()}
        oneLine
        wrapMeta
        onOpen={() => props.ctx.toggle(job().id)}
        trailing={trailing()}
        menu={menu()}
      />
      <div class={["space-y-1.5 pb-2 pl-13 empty:hidden", live() && "-mt-1.5"]}>
        <Show when={live()}>
          <Progress value={Math.round(job().progress)} label="Progress" />
          <Show when={Object.keys(previews()).length > 1}>
            <div class="flex flex-wrap gap-1.5">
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
        <Show when={shrinks() || localVideo()}>
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Show when={localVideo()}>
              <Button size="sm" variant="secondary" onClick={() => runLocally.mutate(job().id)}>
                Make With Local Video
              </Button>
            </Show>
            <Show when={shrinks()}>
              <Button size="sm" variant="secondary" onClick={() => smaller.mutate(job().id)}>
                Retry Smaller
              </Button>
            </Show>
          </div>
        </Show>
        <Show when={open()}>
          <Show when={live() && previews()[0]}>
            {(src) => <img src={src()} alt="Output So Far" class="max-h-64 rounded-md" />}
          </Show>
          <Sent job={job()} />
          <Show when={failed()}>
            <JobPromptHistory job={job()} />
          </Show>
        </Show>
      </div>
    </div>
  );
}
